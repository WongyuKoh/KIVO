'use strict'

const { app, BrowserWindow, Menu, dialog, shell, utilityProcess } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const {
  configuredPort,
  externalTarget,
  isAppUrl,
  kivoStatus,
  resolveVaultPath,
} = require('./runtime.cjs')

app.setName('KIVO')
const appData = path.resolve(
  process.env.KIVO_DESKTOP_USER_DATA || path.join(app.getPath('appData'), 'KIVO'),
)
fs.mkdirSync(appData, { recursive: true, mode: 0o700 })
app.setPath('userData', appData)

const development = !app.isPackaged
const resources = development ? app.getAppPath() : process.resourcesPath
let baseUrl
let mainWindow
let ownedServer
let stopping = false
let stopped = false

function log(message) {
  try {
    const dir = path.join(appData, 'logs')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(path.join(dir, 'desktop.log'), `[${new Date().toISOString()}] ${message}\n`, {
      mode: 0o600,
    })
  } catch {
    // Logging must not interrupt shutdown or startup.
  }
}

function openExternal(value) {
  const url = externalTarget(value, baseUrl)
  if (url) void shell.openExternal(url).catch(() => log('Could not open the external link.'))
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: 'KIVO',
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  })
  mainWindow = win
  const { webContents } = win
  webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  webContents.on('will-navigate', (event, url) => {
    const target = event.url ?? url
    if (isAppUrl(target, baseUrl)) return
    event.preventDefault()
    openExternal(target)
  })
  webContents.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if ((event.isMainFrame ?? isMainFrame) && !isAppUrl(event.url ?? url, baseUrl))
      event.preventDefault()
  })
  webContents.on('will-attach-webview', (event) => event.preventDefault())
  const allowed = (permission, origin) =>
    (permission === 'clipboard-sanitized-write' || permission === 'fullscreen') &&
    isAppUrl(origin, baseUrl)
  webContents.session.setPermissionCheckHandler((_source, permission, origin) =>
    allowed(permission, origin),
  )
  webContents.session.setPermissionRequestHandler((_source, permission, reply, details) => {
    reply(allowed(permission, details.requestingUrl))
  })
  win.once('ready-to-show', () => win.show())
  win.once('closed', () => {
    if (mainWindow === win) mainWindow = undefined
  })
  return win.loadURL(baseUrl + '/')
}

function installMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'KIVO',
        submenu: [
          { role: 'about', label: 'KIVO 정보' },
          { label: '기본 브라우저에서 열기', click: () => openExternal(baseUrl + '/') },
          { type: 'separator' },
          { role: 'hide', label: 'KIVO 숨기기' },
          { role: 'hideOthers', label: '다른 앱 숨기기' },
          { role: 'unhide', label: '모두 보기' },
          { type: 'separator' },
          { role: 'quit', label: 'KIVO 종료' },
        ],
      },
      {
        label: '편집',
        submenu: [
          { role: 'undo', label: '실행 취소' },
          { role: 'redo', label: '다시 실행' },
          { type: 'separator' },
          { role: 'cut', label: '오려두기' },
          { role: 'copy', label: '복사하기' },
          { role: 'paste', label: '붙여넣기' },
          { role: 'selectAll', label: '모두 선택' },
        ],
      },
      {
        label: '보기',
        submenu: [
          { role: 'reload', label: '새로고침' },
          ...(development ? [{ role: 'toggleDevTools', label: '개발자 도구' }] : []),
          { type: 'separator' },
          { role: 'resetZoom', label: '실제 크기' },
          { role: 'zoomIn', label: '확대' },
          { role: 'zoomOut', label: '축소' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '전체 화면' },
        ],
      },
      {
        label: '창',
        submenu: [
          { role: 'minimize', label: '최소화' },
          { role: 'close', label: '창 닫기' },
        ],
      },
    ]),
  )
}

async function pickFolder(child) {
  let folder
  try {
    if (mainWindow && !mainWindow.isDestroyed() && !stopping) {
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: 'KIVO에서 읽고 편집할 마크다운 문서 폴더를 선택하세요.',
        properties: ['openDirectory'],
      })
      if (!canceled) folder = filePaths[0]
    }
  } finally {
    if (ownedServer === child) child.postMessage({ type: 'folder-result', path: folder })
  }
}

function startServer(port, vaultPath) {
  const serverEntry = path.join(resources, development ? 'dist-electron/server.cjs' : 'server.cjs')
  const dist = path.join(resources, 'dist')
  if (!fs.existsSync(serverEntry) || !fs.existsSync(path.join(dist, 'index.html'))) {
    throw new Error('KIVO 실행 파일을 찾을 수 없습니다. 데스크탑 빌드를 다시 만들어 주세요.')
  }
  const env = { ...process.env, PORT: String(port), KIVO_DEFAULT_VAULT: vaultPath, KIVO_DIST: dist }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const child = utilityProcess.fork(serverEntry, [], {
    cwd: resources,
    env,
    stdio: 'pipe',
    serviceName: 'KIVO Local Server',
  })
  ownedServer = child
  return new Promise((resolve, reject) => {
    let ready = false
    const timeout = setTimeout(
      () => reject(new Error('KIVO 로컬 서버가 제한 시간 안에 시작되지 않았습니다.')),
      15_000,
    )
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', (text) => log(String(text).trimEnd()))
    }
    child.on('message', (message) => {
      if (message?.type === 'ready') {
        clearTimeout(timeout)
        ready = true
        log('Started the desktop server.')
        resolve()
      }
      if (message?.type === 'startup-error' && message.code === 'EADDRINUSE') {
        reject(new Error(`포트 ${port}이 다른 프로그램에서 사용 중입니다.`))
      }
      if (message?.type === 'pick-folder') {
        void pickFolder(child).catch(() => log('Could not open the folder picker.'))
      }
    })
    child.once('exit', (code) => {
      clearTimeout(timeout)
      if (ownedServer === child) ownedServer = undefined
      log(`Desktop server exited (${code}).`)
      if (!ready) reject(new Error('KIVO 로컬 서버를 시작하지 못했습니다.'))
      else if (!stopping) {
        dialog.showErrorBox('KIVO 로컬 서버가 종료되었습니다', 'KIVO 앱을 다시 열어 주세요.')
        app.quit()
      }
    })
  })
}

async function ensureServer(port) {
  const status = await kivoStatus(port)
  if (status === 'kivo') {
    log('Reusing the existing local KIVO server.')
    return
  }
  if (status === 'occupied') {
    throw new Error(
      `포트 ${port}에서 KIVO 서버를 확인할 수 없습니다. 포트를 사용 중인 프로그램을 확인해 주세요.`,
    )
  }
  const vaultPath = resolveVaultPath({
    userData: appData,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
  })
  await startServer(port, vaultPath)
}

function stopServer(child) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill()
      resolve()
    }, 2800)
    child.once('exit', () => {
      clearTimeout(timeout)
      resolve()
    })
    try {
      child.postMessage({ type: 'shutdown' })
    } catch {
      child.kill()
    }
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
  app.on('window-all-closed', () => app.quit())
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.quit())
  app.on('before-quit', (event) => {
    if (stopped || !ownedServer) {
      stopping = true
      return
    }
    event.preventDefault()
    if (stopping) return
    stopping = true
    void stopServer(ownedServer).finally(() => {
      stopped = true
      app.quit()
    })
  })
  app.whenReady().then(async () => {
    try {
      const port = configuredPort()
      baseUrl = `http://127.0.0.1:${port}`
      await ensureServer(port)
      if (!stopping) {
        installMenu()
        await createWindow()
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '알 수 없는 오류가 발생했습니다.'
      log(`Startup failed: ${message}`)
      if (!stopping) dialog.showErrorBox('KIVO를 시작할 수 없습니다', message)
      app.quit()
    }
  })
}
