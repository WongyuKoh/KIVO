import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app.ts'
import { Vault } from '../server/vault.ts'
import type { Workspace } from '../shared/model.ts'

process.env.KIVO_CODEX_ENABLED = 'false'
test('같은 제목의 문서를 공간별로 구분하고 연결은 직접 선택한 폴더에만 허용한다', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kivo-routing-')))
  const local = join(root, 'local'),
    docs = join(root, 'docs'),
    config = join(root, 'config')
  await mkdir(local)
  await mkdir(docs)
  await writeFile(join(docs, '게시.md'), '원본')
  const app = createApp(
    new Vault(local),
    '',
    false,
    '기본',
    async () => ({ name: 'docs', vault: new Vault(docs) }),
    config,
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await rm(root, { recursive: true, force: true })
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const api = 'http://127.0.0.1:' + address.port + '/api/'
  const post = (path: string, body: unknown) =>
    fetch(api + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const workspace = async (query = '') =>
    (await (await fetch(api + 'workspace' + query)).json()) as Workspace
  const draft = {
    title: '같은 제목',
    folder: '',
    tags: [],
    favorite: false,
    cover: '',
    body: '기본 문서',
  }
  const { id } = await (await post('spaces', { name: '새 공간' })).json()
  const query = '?space=' + id
  const first = await (await post('notes', draft)).json()
  const second = await (await post('notes' + query, { ...draft, body: '새 문서' })).json()
  assert.notEqual(first.id, second.id)
  assert.equal((await workspace()).notes[0].body, '기본 문서')
  assert.equal((await workspace(query)).notes[0].body, '새 문서')
  assert.equal((await fetch(api + 'notes/' + first.id + '/raw' + query)).status, 404)
  assert.equal((await fetch(api + 'workspace?space=missing')).status, 404)
  assert.equal((await post('notes?space=&space=default', draft)).status, 400)
  assert.equal((await post('mounts' + query, { path: docs, folder: '회의' })).status, 400)
  const chosen = await (await post('mounts/select', {})).json()
  assert.deepEqual(Object.keys(chosen).sort(), ['name', 'ticket'])
  const link = { ticket: chosen.ticket, folder: '회의' }
  assert.equal((await post('mounts' + query, link)).status, 201)
  assert.equal((await post('mounts', link)).status, 400)
  assert.equal((await workspace()).notes.length, 1)
  const after = await workspace(query)
  assert.deepEqual(after.mounts, ['회의'])
  assert.equal(after.notes.find((n) => n.folder === '회의')?.body, '원본')
  assert.equal(await readFile(join(docs, '게시.md'), 'utf8'), '원본')
  const space = await (await post('folder', {})).json()
  assert.equal(space.kind, 'obsidian')
  assert.equal((await workspace('?space=' + space.id)).notes[0].body, '원본')
  assert.equal((await workspace()).notes[0].body, '기본 문서')
})
