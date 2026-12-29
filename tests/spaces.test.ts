import assert from 'node:assert/strict'
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Spaces } from '../server/spaces.ts'
import { Vault } from '../server/vault.ts'
import { AppError } from '../shared/model.ts'

const status = (code: number) => (error: unknown) => error instanceof AppError && error.status === code
const initial = { id: 'default', name: '내 문서함', kind: 'default' }
const draft = { title: '회의', folder: '', body: '일정', tags: [], favorite: false, cover: '' }

async function setup(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'kivo-spaces-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, '기본')
  await mkdir(root)
  const privateDir = join(dir, '설정')
  const vault = new Vault(root)
  // 실제 홈이나 Mac 선택 창을 사용하지 않는다.
  const open = (selected: string, base = root) =>
    new Spaces(
      new Vault(base),
      initial.name,
      async () => ({ vault: new Vault(selected), name: basename(selected) }),
      privateDir,
    )
  const spaces = new Spaces(vault, initial.name, undefined, privateDir)
  const localDir = join(root, '.kivo')
  const manifest = join(localDir, 'spaces.json')
  return { dir, root, privateDir, vault, open, spaces, localDir, manifest }
}

test('목록 조회와 잘못된 요청은 기존 폴더를 바꾸지 않으며 기본 문서함을 유지한다', async (t) => {
  const { dir, root, privateDir, spaces, vault, open } = await setup(t)
  await writeFile(join(root, '기존.md'), '원문')
  assert.deepEqual(await open(dir).list(), [initial])
  assert.equal((await spaces.get('default')).vault, vault)
  assert.equal((await spaces.get('default')).name, initial.name)
  for (const id of ['', '.', '../기본', root, 'constructor', 'default/..', '0'.repeat(32)])
    await assert.rejects(spaces.get(id), status(404))
  for (const name of [
    '',
    '  ',
    ' .숨김',
    '가/나',
    '..\\이동',
    '가\0나',
    '가\n나',
    '문'.repeat(100),
    null,
  ])
    await assert.rejects(spaces.create(name as string), status(400))
  await assert.rejects(spaces.create(initial.name), status(409))
  await assert.rejects(spaces.pick(), status(403))
  const cancelled = new Spaces(
    vault,
    initial.name,
    async () => {
      throw new AppError(400, '취소')
    },
    privateDir,
  )
  await assert.rejects(cancelled.pick(), status(400))
  assert.deepEqual(
    (await readdir(root)).map((f) => f.normalize()),
    ['기존.md'],
  )
  await assert.rejects(stat(privateDir), { code: 'ENOENT' })
})

test('빈 로컬 공간의 같은 제목 문서는 서로 격리되고 재시작 후에도 다시 열린다', async (t) => {
  const { root, spaces, vault, localDir, privateDir, manifest } = await setup(t)
  const first = await spaces.create('  자료  ')
  const second = await spaces.create('일정')
  assert.deepEqual(first, { id: first.id, name: '자료', kind: 'local' })
  assert.notEqual(first.id, second.id)
  const a = (await spaces.get(first.id)).vault
  const b = (await spaces.get(second.id)).vault
  assert.deepEqual(await a.list(), [])
  assert.deepEqual(await b.list(), [])
  const note = await a.create(draft)
  const other = await b.create({ ...draft, body: '본문' })
  assert.deepEqual(await vault.list(), [])
  await assert.rejects(b.raw(note.id), status(404))
  const restarted = new Spaces(new Vault(root), initial.name, undefined, privateDir)
  assert.deepEqual(await restarted.list(), [initial, first, second])
  assert.deepEqual(await (await restarted.get(first.id)).vault.list(), [note])
  assert.deepEqual(await (await restarted.get(second.id)).vault.list(), [other])
  assert.equal((await spaces.get(first.id)).vault, a)
  assert.equal((await spaces.get('default')).vault, vault)
  assert.equal((await stat(manifest)).mode & 0o777, 0o600)
  assert.equal((await stat(localDir)).mode & 0o777, 0o700)
  await assert.rejects(stat(privateDir), { code: 'ENOENT' })
})

test('동시 생성은 순서대로 반영하고 정규화된 이름이 겹치면 한 건만 반영한다', async (t) => {
  const { dir, spaces, open } = await setup(t)
  const other = open(dir)
  const [one, two] = await Promise.all([
    spaces.create('기획'),
    other.create('연구'),
    assert.rejects(other.create('기획'.normalize('NFD')), status(409)),
  ])
  const three = await spaces.create('Kivo')
  await assert.rejects(other.create('kivo'), status(409))
  assert.deepEqual(await spaces.list(), [initial, one, two, three])
})

test('선택한 기존 폴더만 사용자 전용 목록에 기록하며 재시작해도 원문과 경로를 보호한다', async (t) => {
  const { dir, root, spaces, privateDir, open, manifest } = await setup(t)
  const obsidian = join(dir, '관찰')
  await mkdir(obsidian)
  const file = join(obsidian, '노트.md')
  await writeFile(file, '외부 원문')
  const local = await spaces.create('개인')
  const selected = open(obsidian)
  const [space, again] = await Promise.all([selected.pick(), open(obsidian).pick()])
  assert.deepEqual(space, { id: space.id, name: '관찰', kind: 'obsidian' })
  assert.deepEqual(again, space)
  const reopened = open(obsidian)
  assert.deepEqual(await reopened.list(), [initial, local, space])
  const { vault, name } = await reopened.get(space.id)
  assert.equal(name, '관찰')
  assert.equal((await vault.list())[0].body, '외부 원문')
  assert.equal(await readFile(file, 'utf8'), '외부 원문')
  assert.equal((await readdir(obsidian)).length, 1)
  assert.ok(!(await readFile(manifest, 'utf8')).includes(obsidian))
  const [settings] = await readdir(privateDir)
  assert.equal((await stat(privateDir)).mode & 0o777, 0o700)
  assert.equal((await stat(join(privateDir, settings))).mode & 0o777, 0o600)
  assert.ok((await readFile(join(privateDir, settings), 'utf8')).includes(await realpath(obsidian)))
  await assert.rejects(spaces.get(space.id), status(404))
  const another = join(dir, '다른 문서함')
  await mkdir(another)
  assert.deepEqual(await open(obsidian, another).list(), [initial])
  await assert.rejects(open(obsidian, another).get(space.id), status(404))
  await rename(root, join(dir, '원본'))
  await mkdir(root)
  await assert.rejects(open(obsidian).get(space.id), status(404))
})

test('기본·연결 폴더의 상하위 경로와 숨김 폴더, 링크를 통한 연결을 거부한다', async (t) => {
  const { dir, root, open } = await setup(t)
  const parent = join(dir, '외부')
  const target = join(parent, '자료')
  const child = join(target, '하위')
  const nested = join(root, '하위')
  const hidden = join(dir, '.비공개', '하위')
  const alias = join(dir, '링크')
  for (const path of [child, nested, hidden]) await mkdir(path, { recursive: true })
  await symlink(parent, alias)
  const registered = await open(target).pick()
  for (const path of [dir, root, nested, parent, child])
    await assert.rejects(open(path).pick(), status(409))
  for (const path of [hidden, alias, join(alias, '자료')])
    await assert.rejects(open(path).pick(), status(400))
  assert.deepEqual(await open(target).list(), [initial, registered])
})

test('연결 뒤 상위 경로가 링크로 바뀌거나 원래 디렉터리가 교체되면 다시 열지 않는다', async (t) => {
  const { dir, open } = await setup(t)
  const parent = join(dir, '외부')
  const target = join(parent, '기록')
  const backup = join(dir, '보관')
  await mkdir(target, { recursive: true })
  const selected = open(target)
  const { id } = await selected.pick()
  await selected.get(id)
  await rename(parent, backup)
  await symlink(backup, parent)
  await assert.rejects(selected.get(id), status(404))
  await unlink(parent)
  await mkdir(target, { recursive: true })
  await assert.rejects(open(target).get(id), status(404))
})

test('문서함의 조작된 목록은 외부 경로를 열 수 없고 기존 목록을 덮어쓰지 않는다', async (t) => {
  const { dir, open, localDir, manifest } = await setup(t)
  const target = join(dir, '위조 대상')
  await mkdir(target)
  await mkdir(localDir, { mode: 0o700 })
  const selected = open(target)
  const id = 'a'.repeat(32)
  const forged = { id, kind: 'obsidian', name: '외부', path: target, identity: '위조' }
  for (const item of [forged, { ...forged, id: '../../탈출', kind: 'local' }]) {
    const json = JSON.stringify({ version: 1, spaces: [item] })
    await writeFile(manifest, json, { mode: 0o600 })
    assert.deepEqual(await selected.list(), [initial])
    await assert.rejects(selected.get(item.id), status(404))
    await assert.rejects(selected.create('추가'), status(409))
    assert.equal(await readFile(manifest, 'utf8'), json)
  }
  await writeFile(manifest, '{')
  await assert.rejects(selected.create('수정'), status(409))
  assert.equal(await readFile(manifest, 'utf8'), '{')
  assert.deepEqual(await readdir(target), [])
})

test('기존 공간 및 내부 설정 경로를 심볼릭 링크로 바꿔도 열거나 쓰지 않는다', async (t) => {
  const { dir, localDir, manifest, privateDir, spaces, open } = await setup(t)
  const target = join(dir, '링크 대상')
  await mkdir(target, { mode: 0o700 })
  const { id } = await spaces.create('내용')
  const path = join(localDir, id)
  await spaces.get(id)
  await rename(path, join(dir, '기존'))
  await symlink(target, path)
  await assert.rejects(spaces.get(id), status(404))
  await rename(manifest, join(dir, '목록'))
  await symlink(join(dir, '목록'), manifest)
  await assert.rejects(spaces.create('추가'), status(409))
  await rename(localDir, join(dir, '원본'))
  await symlink(target, localDir)
  await assert.rejects(spaces.create('추가'), status(409))
  await unlink(localDir)
  await symlink(target, privateDir)
  await assert.rejects(open(target).pick(), status(409))
  assert.deepEqual(await readdir(target), [])
})

test('다른 사용자가 읽을 수 있거나 하드 링크로 연결된 외부 목록은 신뢰하지 않는다', async (t) => {
  const { dir, privateDir, open } = await setup(t)
  const target = join(dir, '외부')
  await mkdir(target)
  const selected = open(target)
  const { id } = await selected.pick()
  const file = join(privateDir, (await readdir(privateDir))[0])
  const original = await readFile(file, 'utf8')
  await chmod(file, 0o644)
  await assert.rejects(selected.get(id), status(404))
  await assert.rejects(selected.pick(), status(409))
  await chmod(file, 0o600)
  await link(file, join(dir, '복제'))
  await assert.rejects(selected.get(id), status(404))
  await assert.rejects(selected.pick(), status(409))
  assert.equal(await readFile(file, 'utf8'), original)
})

test('문서함에서 연결 폴더의 ID를 복제해도 해당 폴더의 요청을 가로채지 못한다', async (t) => {
  const { dir, open, localDir, manifest } = await setup(t)
  const target = join(dir, '외부')
  await mkdir(target)
  await writeFile(join(target, '외부.md'), '실제 본문')
  const selected = open(target)
  const trusted = await selected.pick()
  await mkdir(localDir, { mode: 0o700 })
  await mkdir(join(localDir, trusted.id), { mode: 0o700 })
  const copy = { ...trusted, kind: 'local', name: '복제' }
  await writeFile(manifest, JSON.stringify({ version: 1, spaces: [copy] }), { mode: 0o600 })
  const restarted = open(target)
  assert.deepEqual(await restarted.list(), [initial, trusted])
  const { vault } = await restarted.get(trusted.id)
  assert.equal((await vault.list())[0].body, '실제 본문')
  await assert.rejects(restarted.create('추가'), status(409))
})

test('목록 크기를 초과해 저장에 실패하면 빈 공간을 정리하고 기존 목록을 보존한다', async (t) => {
  const { spaces, localDir, manifest } = await setup(t)
  await mkdir(localDir, { mode: 0o700 })
  const item = (i: number) => ({
    id: String(i).padStart(32, '0'),
    name: String(i).padStart(255, 'x'),
    kind: 'local',
  })
  const header = { version: 1, spaces: [] }
  const length = Math.floor(
    (1024 * 1024 - JSON.stringify(header).length) / (JSON.stringify(item(0)).length + 1),
  )
  const raw = JSON.stringify({ ...header, spaces: Array.from({ length }, (_, i) => item(i)) })
  await writeFile(manifest, raw, { mode: 0o600 })
  await assert.rejects(spaces.create('y'.repeat(255)), status(413))
  assert.deepEqual(await readdir(localDir), ['spaces.json'])
  assert.equal(await readFile(manifest, 'utf8'), raw)
})

test('재마운트 뒤에도 같은 inode·생성 시각의 외부 공간을 찾고 다른 디렉터리는 거부한다', async (t) => {
  const { dir, open, privateDir } = await setup(t)
  const target = join(dir, '외부 문서')
  await mkdir(target)
  const selected = open(target)
  const saved = await selected.pick()
  const [name] = await readdir(privateDir)
  const file = join(privateDir, name)
  const original = JSON.parse(await readFile(file, 'utf8'))
  const oldDevice = (value: string) => value.replace(/^\d+:/, '999999:')
  await writeFile(
    file,
    JSON.stringify({
      ...original,
      spaces: original.spaces.map((space: { identity: string }) => ({
        ...space,
        identity: oldDevice(space.identity),
      })),
    }),
  )
  assert.deepEqual(await open(target).list(), [initial, saved])
  assert.equal((await open(target).get(saved.id)).name, '외부 문서')
  await writeFile(
    file,
    JSON.stringify({
      ...original,
      spaces: original.spaces.map((space: { identity: string }) => ({
        ...space,
        identity: space.identity.replace(/:([^:]+)$/, ':0'),
      })),
    }),
  )
  await assert.rejects(open(target).get(saved.id), status(404))
})
