import { copyFile, mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outdir = resolve(root, 'dist-mobile')

await rm(outdir, { recursive: true, force: true })
await mkdir(outdir, { recursive: true })

await build({
  absWorkingDir: root,
  entryPoints: ['mobile/src/main.ts'],
  outfile: resolve(outdir, 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
})

for (const file of ['index.html', 'style.css', 'kivo.svg']) {
  await copyFile(resolve(root, 'mobile', file), resolve(outdir, file))
}

console.log('모바일 연결 화면을 dist-mobile/에 빌드했습니다.')
