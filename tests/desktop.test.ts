import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { configuredPort, externalTarget, isAppUrl, kivoStatus, resolveVaultPath } = createRequire(
  import.meta.url,
)('../electron/runtime.cjs')

test('Electron의 로컬 출처와 외부로 열 수 있는 URL을 구분한다', () => {
  const local = 'http://127.0.0.1:4317'
  assert.equal(externalTarget('/?notion=connect', local), local + '/?notion=connect')
  assert.equal(externalTarget('https://example.test/doc', local), 'https://example.test/doc')
  assert.equal(externalTarget('mailto:test@example.test', local), 'mailto:test@example.test')
  for (const url of ['file:///tmp/file', 'data:text/plain,hello', 'https://user:pass@example.test/']) {
    assert.equal(externalTarget(url, local), undefined)
    assert.equal(isAppUrl(url, local), false)
  }
  assert.equal(isAppUrl(local + '/?notion=connect', local), true)
  assert.equal(isAppUrl('blob:' + local + '/opaque', local), false)
  assert.equal(isAppUrl('http://127.0.0.1:4318', local), false)
  assert.equal(configuredPort({}), 4317)
  assert.throws(() => configuredPort({ KIVO_DESKTOP_PORT: '65536' }), /포트/)
})

test('패키지의 기본 문서함과 지정한 기존 문서함을 구분하고 없는 지정 경로는 만들지 않는다', async (t) => {
  const userData = await mkdtemp(join(tmpdir(), 'kivo-desktop-config-'))
  t.after(() => rm(userData, { force: true, recursive: true }))
  const config = { userData, isPackaged: true, appPath: '/Applications/KIVO.app', env: {} }
  assert.equal(resolveVaultPath(config), join(userData, 'vault'))
  const existing = join(userData, 'existing')
  await mkdir(existing)
  const settings = join(userData, 'settings.json')
  await writeFile(settings, JSON.stringify({ vaultPath: existing }), { mode: 0o600 })
  assert.equal(resolveVaultPath(config), existing)
  await writeFile(settings, JSON.stringify({ vaultPath: join(userData, 'missing') }))
  assert.throws(() => resolveVaultPath(config), /문서함 폴더를 열 수 없습니다/)
  await writeFile(settings, '{')
  assert.throws(() => resolveVaultPath(config), /설정 파일/)
})

test('KIVO 웹 서버만 재사용하고 다른 로컬 HTTP 서비스는 구별한다', async (t) => {
  let serveKivo = true
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/app.webmanifest') {
      res.end(JSON.stringify({ short_name: serveKivo ? 'KIVO' : 'Other', start_url: '/' }))
    } else if (req.url === '/api/spaces') {
      res.end(JSON.stringify({ spaces: [{ id: 'default', kind: 'default' }], canPick: true }))
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  assert.equal(await kivoStatus(address.port), 'kivo')
  serveKivo = false
  assert.equal(await kivoStatus(address.port), 'occupied')
})
