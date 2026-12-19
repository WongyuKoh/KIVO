import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkBinding, createApp } from '../server/app.ts'
import { openFolder } from '../server/folders.ts'
import { connections, findNote, headings } from '../shared/links.ts'
import { related } from '../shared/search.ts'
import type { Workspace } from '../shared/model.ts'

process.env.KIVO_CODEX_ENABLED = 'false'

async function server(t: TestContext, password = '') {
  const dir = await mkdtemp(join(tmpdir(), 'kivo-api-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = join(dir, '가이드.md')
  await writeFile(first, '시작 문서 [[팀/회의록]]')
  await mkdir(join(dir, '팀'))
  await writeFile(
    join(dir, '팀', '회의록.md'),
    '## 공지\n\n출시 일정은 월요일입니다. [참고](../가이드.md)',
  )
  const { vault } = await openFolder(dir)
  const app = createApp(vault, password)
  const http = app.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(async () => {
    http.close()
    http.closeAllConnections()
    await once(http, 'close')
  })
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const api = 'http://127.0.0.1:' + address.port + '/api/'
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(api + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  return { dir, first, api, post, vault }
}

test('외부 바인딩은 비밀번호를 요구하고 로그인 세션은 로그아웃 후 만료된다', async (t) => {
  assert.throws(() => checkBinding('0.0.0.0', 'short'))
  assert.doesNotThrow(() => checkBinding('127.0.0.1', ''))
  const password = 'test-session-only'
  const { api, post } = await server(t, password)
  assert.equal((await fetch(api + 'workspace')).status, 401)
  assert.equal((await fetch(api + 'notes/abc/raw')).status, 401)
  assert.equal((await post('ask', {})).status, 401)
  assert.equal((await post('login', { password: 'wrong' })).status, 401)
  const login = await post('login', { password })
  const session = login.headers.get('set-cookie')!
  assert.match(session, /HttpOnly/)
  assert.match(session, /SameSite=Strict/)
  const headers = { cookie: session.split(';')[0] }
  assert.equal((await fetch(api + 'workspace', { headers })).status, 200)
  assert.equal((await post('logout', {}, headers)).status, 200)
  assert.equal((await fetch(api + 'workspace', { headers })).status, 401)
})

test('외부 폴더를 열어도 원문과 디렉터리를 변경하지 않고, 변경된 경우에만 다시 받는다', async (t) => {
  const { dir, first, api, post } = await server(t)
  const initial = (await (await fetch(api + 'workspace')).json()) as Workspace
  assert.equal(initial.notes.length, 2)
  assert.equal((await readdir(dir)).length, 2)
  assert.equal(await readFile(first, 'utf8'), '시작 문서 [[팀/회의록]]')
  const refresh = () => fetch(api + 'workspace?since=' + initial.version).then((r) => r.json())
  assert.equal(await refresh(), null)
  await writeFile(first, '외부 편집기로 수정')
  const changed = (await refresh()) as Workspace
  assert.ok(changed.notes.some((n) => n.body === '외부 편집기로 수정'))
  assert.notEqual(changed.version, initial.version)
  assert.equal((await post('folder', { path: dir })).status, 403)
  assert.equal((await post('notes', {}, { origin: 'https://example.com' })).status, 403)
})

test('경로·별칭·상대 경로와 코드 블록을 구별하고, 한국어 질문에 맞는 문서를 찾는다', async (t) => {
  const { vault } = await server(t)
  const notes = await vault.list()
  const a = findNote(notes, '가이드', '')!
  const b = findNote(notes, '팀/회의록|기록', '')!
  assert.equal(findNote(notes, '../가이드.md', '팀')?.id, a.id)
  assert.deepEqual(
    new Set(connections(notes).map((pair) => pair.join(':'))),
    new Set([a.id + ':' + b.id, b.id + ':' + a.id]),
  )
  assert.equal(connections([{ ...a, body: '`[[회의록]]`\n~~~\n[[회의록]]\n~~~' }, b]).length, 1)
  assert.equal(related('출시 일정은 언제인가요?', notes)[0].note.id, b.id)
  assert.equal(related('출시 일정', [{ ...b, trashed: true }]).length, 0)
  assert.deepEqual(headings(b.body), [{ level: 2, text: '공지' }])
})

test('모바일 실행은 공인 주소와 루프백을 제외한 사설 IPv4를 고른다', async () => {
  const { privateAddress } = await import('../server/network.ts')
  const entry = (address: string) => ({
    address,
    internal: false,
    family: 'IPv4' as const,
    mac: '',
    netmask: '',
    cidr: null,
  })
  assert.equal(
    privateAddress({ en0: [entry('127.0.0.1'), entry('192.0.2.1'), entry('192.168.1.3')] }),
    '192.168.1.3',
  )
  assert.throws(() => privateAddress({ en0: [entry('172.32.1.1')] }))
})
