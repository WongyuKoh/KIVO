import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electronBinary from 'electron'
import { _electron as electron, expect } from '@playwright/test'

const appPath = resolve('.')
const temp = await realpath(await mkdtemp(join(tmpdir(), 'kivo-electron-test-')))
const allocator = createServer().listen(0, '127.0.0.1')
await once(allocator, 'listening')
const { port } = allocator.address()
allocator.close()
await once(allocator, 'close')
const base = `http://127.0.0.1:${port}`
const userData = join(temp, 'app-data')
const vault = join(temp, 'vault')
const selected = join(temp, 'picked-documents')
const home = join(temp, 'home')
await Promise.all([mkdir(vault), mkdir(selected), mkdir(home)])
const env = {
  ...process.env,
  HOME: home,
  KIVO_CODEX_ENABLED: 'false',
  KIVO_SAMPLE: 'true',
  KIVO_DESKTOP_PORT: String(port),
  KIVO_DESKTOP_USER_DATA: userData,
  KIVO_DESKTOP_VAULT: vault,
}
for (const key of [
  'ELECTRON_RUN_AS_NODE',
  'KIVO_NOTION_REDIRECT_URI',
  'KIVO_NOTION_CLIENT_ID',
  'KIVO_NOTION_CLIENT_SECRET',
])
  delete env[key]
let desktop
let second
try {
  desktop = await electron.launch({
    executablePath: electronBinary,
    args: [appPath],
    cwd: appPath,
    env,
    timeout: 20_000,
  })
  const page = await desktop.firstWindow({ timeout: 20_000 })
  await expect(page.getByRole('heading', { name: 'KIVO 사용 가이드', level: 1 })).toBeVisible()
  assert.equal(new URL(page.url()).origin, base)
  assert.deepEqual(
    await page.evaluate(() => ({ desktop: window.kivoDesktop, require: typeof window.require })),
    {
      desktop: true,
      require: 'undefined',
    },
  )
  console.log('Electron 기본 문서함 로드 · Node 권한 분리 확인')

  second = spawn(electronBinary, [appPath], { cwd: appPath, env, stdio: 'ignore' })
  const timer = setTimeout(() => second.kill('SIGTERM'), 7000)
  const [code] = await once(second, 'exit').finally(() => clearTimeout(timer))
  assert.equal(code, 0)
  assert.equal(desktop.windows().length, 1)
  console.log('동일 사용자 데이터에서 두 번째 앱 인스턴스 차단 확인')

  await desktop.evaluate(({ dialog, shell }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    shell.openExternal = async (url) => {
      globalThis.kivoTestOpened = url
    }
  }, selected)
  const added = await page.evaluate(async () => {
    const response = await fetch('/api/folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    return { status: response.status, data: await response.json() }
  })
  assert.equal(added.status, 201, JSON.stringify(added.data))
  assert.equal(added.data.name, 'picked-documents')
  console.log('Electron 폴더 선택과 로컬 서버 IPC 연결 확인')

  await page.goto(base + '/?notion=connect')
  await page.getByRole('button', { name: '브라우저에서 Notion 연결' }).click()
  await expect
    .poll(() => desktop.evaluate(() => globalThis.kivoTestOpened))
    .toBe(base + '/?notion=connect')
  assert.equal(desktop.windows().length, 1)
  await page.evaluate(() => window.open('data:text/plain,blocked'))
  assert.equal(await desktop.evaluate(() => globalThis.kivoTestOpened), base + '/?notion=connect')
  console.log('Notion 승인 시작을 기본 브라우저로 전달 · 허용하지 않는 링크 차단 확인')

  await desktop.close()
  desktop = undefined
  let closed = false
  for (let i = 0; i < 12; i++) {
    try {
      await fetch(base + '/', { signal: AbortSignal.timeout(500) })
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') {
        closed = true
        break
      }
    }
    await delay(100)
  }
  assert.ok(closed, 'The desktop-owned server should be stopped on exit.')
  console.log('앱 종료 후 앱이 시작한 HTTP 서버 종료 확인')
} finally {
  if (second && second.exitCode === null && !second.signalCode) second.kill('SIGTERM')
  await desktop?.close().catch(() => {})
  await rm(temp, { recursive: true, force: true })
}
