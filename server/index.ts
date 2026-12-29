import 'dotenv/config'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { privateAddress } from './network.ts'
import { openFolder, chooseFolder } from './folders.ts'
import { existsSync } from 'node:fs'
import { Vault } from './vault.ts'
import { createApp, checkBinding, isLocal } from './app.ts'
import { samples } from './samples.ts'

const env = process.env
const mobile = process.argv.includes('--mobile')
const host = mobile ? privateAddress() : env.KIVO_HOST || '127.0.0.1'
const temporary = mobile && !env.KIVO_PASSWORD
if (temporary && !process.stdout.isTTY)
  throw new Error('모바일 실행은 대화형 터미널을 쓰거나 KIVO_PASSWORD를 설정하세요.')
const password = temporary ? randomBytes(12).toString('base64url') : env.KIVO_PASSWORD || ''
const port = Number(env.PORT || 4317)
checkBinding(host, password)
const source = process.argv.slice(2).find((arg) => !arg.startsWith('--')) || env.KIVO_VAULT
const selected = source
  ? await openFolder(source)
  : { vault: new Vault(resolve('vault')), name: '내 문서함' }
if (process.argv.includes('--dev')) {
  const { build } = await import('vite')
  // Serve only compiled files. Never expose the vault through Vite's file server.
  const result = await build({ build: { watch: { exclude: ['**/vault/**'] } } })
  if ('on' in result)
    await new Promise<void>((resolve, reject) => {
      result.on('event', (event) => {
        if (event.code === 'END') resolve()
        if (event.code === 'ERROR') reject(event.error)
      })
    })
} else if (!existsSync('dist/index.html')) throw new Error('npm run build를 먼저 실행해 주세요.')

if (!source) await selected.vault.init(env.KIVO_SAMPLE === 'false' ? [] : samples)
const picker = process.platform === 'darwin' && isLocal(host) && !source ? chooseFolder : undefined
const app = createApp(
  selected.vault,
  password,
  env.KIVO_SECURE_COOKIE === 'true',
  selected.name,
  picker,
  undefined,
  Boolean(picker) || env.KIVO_LINKED_FOLDERS === 'true',
)
app.listen(port, host, () => {
  console.log('KIVO · http://' + host + ':' + port)
  if (temporary) console.log('이번 실행의 비밀번호 · ' + password)
})
