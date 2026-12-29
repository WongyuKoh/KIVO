import assert from 'node:assert/strict'
import {
  chmod,
  link,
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
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createNotionStore } from '../server/notionStore.ts'

const token = 'fake-notion-access-token'
const entries = [{ id: 'test', name: '테스트', token, nested: { refresh: 'fake-refresh-token' } }]
const invalid = { message: 'Notion 로그인 저장소를 사용할 수 없습니다.' }

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kivo-notion-store-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const parent = join(root, '.kivo')
  const dir = join(parent, 'notion')
  const store = createNotionStore(dir)
  const key = join(dir, 'notion.key')
  const data = join(dir, 'connections.enc')
  async function denied() {
    await assert.rejects(store.load(), invalid)
    await assert.rejects(store.save([{ token: 'replacement' }]), invalid)
    await assert.rejects(store.save([]), invalid)
  }
  return { root, parent, dir, store, key, data, denied }
}

test('빈 저장소는 만들지 않고 마지막 연결을 해제하면 암호문과 키를 삭제한다', async (t) => {
  const { root, dir, store, key } = await setup(t)
  assert.deepEqual(await store.load(), [])
  await store.save([])
  assert.deepEqual(await readdir(root), [])
  await store.save(entries)
  const originalKey = await readFile(key)
  await store.save([])
  assert.deepEqual(await readdir(dir), [])
  assert.deepEqual(await createNotionStore(dir).load(), [])
  await store.save(entries)
  assert.notDeepEqual(await readFile(key), originalKey)
  assert.deepEqual(await createNotionStore(dir).load(), entries)
})

test('전용 폴더에 암호화하고 매 저장마다 새 IV로 원자 교체해 재시작 후 복원한다', async (t) => {
  const { parent, dir, store, key, data } = await setup(t)
  await store.save(entries)
  for (const path of [parent, dir]) assert.equal((await stat(path)).mode & 0o777, 0o700)
  for (const path of [key, data]) assert.equal((await stat(path)).mode & 0o777, 0o600)
  const originalKey = await readFile(key)
  const first = await readFile(data)
  const inode = (await stat(data)).ino
  assert.equal(originalKey.length, 32)
  assert.equal(first[0], 1)
  for (const value of [token, entries[0].nested.refresh, entries[0].name])
    assert.ok(!first.includes(value))
  await createNotionStore(dir).save(entries)
  const second = await readFile(data)
  assert.notEqual((await stat(data)).ino, inode)
  assert.deepEqual(await readFile(key), originalKey)
  assert.notDeepEqual(second.subarray(1, 13), first.subarray(1, 13))
  assert.notDeepEqual(second.subarray(13, 29), first.subarray(13, 29))
  assert.deepEqual(await createNotionStore(dir).load(), entries)
  assert.deepEqual((await readdir(dir)).sort(), ['connections.enc', 'notion.key'])
})

test('버전·IV·태그·암호문이 바뀌거나 잘린 파일을 덮어쓰지 않는다', async (t) => {
  const { store, data, denied } = await setup(t)
  await store.save(entries)
  const original = await readFile(data)
  for (const offset of [0, 1, 13, 29, -1]) {
    const changed = offset === -1 ? original.subarray(0, 10) : Buffer.from(original)
    if (offset !== -1) changed[offset] ^= 1
    await writeFile(data, changed)
    await denied()
    assert.deepEqual(await readFile(data), changed)
  }
})

test('키가 사라지거나 손상된 경우 새 키로 초기화하지 않는다', async (t) => {
  const { store, key, data, denied } = await setup(t)
  await store.save(entries)
  const original = await readFile(data)
  await unlink(key)
  await denied()
  await assert.rejects(stat(key), { code: 'ENOENT' })
  for (const changed of [Buffer.alloc(31), Buffer.alloc(32)]) {
    await writeFile(key, changed, { mode: 0o600 })
    await denied()
    assert.deepEqual(await readFile(key), changed)
  }
  assert.deepEqual(await readFile(data), original)
})

test('상위 폴더와 전용 폴더, 키와 데이터의 링크를 거부한다', async (t) => {
  const { parent, dir, store, key, data, denied } = await setup(t)
  await store.save(entries)
  for (const path of [parent, dir, key, data]) {
    const backup = path + '.bak'
    await rename(path, backup)
    await symlink(backup, path)
    await denied()
    await unlink(path)
    await rename(backup, path)
    if (path === key || path === data) {
      await link(path, backup)
      await denied()
      await unlink(backup)
    }
  }
  assert.deepEqual(await store.load(), entries)
})

test('최초 저장도 상위 링크를 따라 폴더를 만들지 않는다', async (t) => {
  const { root, parent, denied } = await setup(t)
  await symlink(root, parent)
  await denied()
  assert.deepEqual(await readdir(root), ['.kivo'])
})

test('노출된 권한이나 다른 소유자를 자동으로 수정하지 않는다', async (t) => {
  const { parent, dir, store, key, data, denied } = await setup(t)
  await store.save(entries)
  for (const [path, mode] of [
    [parent, 0o777],
    [dir, 0o755],
    [key, 0o644],
    [data, 0o660],
  ] as const) {
    const original = (await stat(path)).mode & 0o777
    await chmod(path, mode)
    await denied()
    assert.equal((await stat(path)).mode & 0o777, mode)
    await chmod(path, original)
  }
  t.mock.method(process, 'getuid', () => -1, {})
  await denied()
})

test('직렬화 실패 시 비밀을 오류로 노출하지 않고 이전 연결을 보존한다', async (t) => {
  const { store } = await setup(t)
  await store.save(entries)
  const bad = {
    toJSON() {
      throw new Error(token)
    },
  }
  await assert.rejects(store.save([bad]), invalid)
  assert.deepEqual(await store.load(), entries)
})
