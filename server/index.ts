import 'dotenv/config'
import { resolve } from 'node:path'
import { openFolder, chooseFolder } from './folders.ts'
import { existsSync } from 'node:fs'
import { Vault } from './vault.ts'
import { createApp, checkBinding, isLocal } from './app.ts'
import { samples } from './samples.ts'

const env = process.env
const host = env.KIVO_HOST || '127.0.0.1'
const password = env.KIVO_PASSWORD || ''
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
const app = createApp(selected.vault, password, env.KIVO_SECURE_COOKIE === 'true', selected.name, picker)
app.listen(port, host, () => console.log('KIVO · http://' + host + ':' + port))
