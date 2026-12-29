import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { AppError } from '../shared/model.ts'
import { createApp } from './app.ts'
import { pickedRoot } from './folders.ts'
import { samples } from './samples.ts'
import { checkDirectory, Vault } from './vault.ts'

// Run as an Electron utility process, not a separately installed Node binary.
const parent = process.parentPort
let finishPick: ((path: unknown) => void) | undefined

async function pickFolder() {
  if (!parent) throw new AppError(503, '폴더 선택을 열 수 없습니다.')
  if (finishPick) throw new AppError(409, '이미 폴더 선택 창이 열려 있습니다.')
  const selected = await new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => finishPick?.(undefined), 120_000)
    finishPick = (path) => {
      clearTimeout(timer)
      finishPick = undefined
      resolve(path)
    }
    parent.postMessage({ type: 'pick-folder' })
  })
  if (typeof selected !== 'string') throw new AppError(400, '폴더 선택을 취소했습니다.')
  const root = await pickedRoot(selected)
  return { vault: new Vault(root), name: basename(root) }
}

async function start() {
  const { KIVO_DEFAULT_VAULT: vaultPath, KIVO_DIST: staticDir, PORT } = process.env
  const port = Number(PORT)
  if (!parent || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('KIVO 데스크탑 실행 설정을 확인해 주세요.')
  if (!vaultPath || !isAbsolute(vaultPath)) throw new Error('KIVO 문서함 경로가 올바르지 않습니다.')
  if (!staticDir || !isAbsolute(staticDir) || !existsSync(join(staticDir, 'index.html')))
    throw new Error('KIVO 화면 파일을 찾을 수 없습니다.')
  await checkDirectory(vaultPath)
  const vault = new Vault(vaultPath)
  await vault.init(process.env.KIVO_SAMPLE === 'false' ? [] : samples)
  const server = createServer(
    createApp(vault, '', false, '내 문서함', pickFolder, undefined, true, staticDir),
  )
  let stopping = false
  function stop() {
    if (stopping) return
    stopping = true
    finishPick?.(undefined)
    setTimeout(() => server.closeAllConnections(), 1500).unref()
    server.close(() => process.exit(process.exitCode ?? 0))
  }
  parent.on('message', ({ data }) => {
    if (data?.type === 'shutdown') stop()
    if (data?.type === 'folder-result') finishPick?.(data.path)
  })
  process.on('SIGTERM', stop)
  server.on('error', (error: NodeJS.ErrnoException) => {
    parent.postMessage({ type: 'startup-error', code: error.code })
    console.error('KIVO server:', error.code ?? 'listen failed')
    process.exitCode = 1
    stop()
  })
  server.listen(port, '127.0.0.1', () => {
    parent.postMessage({ type: 'ready' })
    console.log('KIVO · http://127.0.0.1:' + port)
  })
}

void start().catch((error) => {
  console.error('KIVO server:', error instanceof Error ? error.message : 'unexpected startup error')
  process.exitCode = 1
})
