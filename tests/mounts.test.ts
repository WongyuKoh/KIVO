import assert from 'node:assert/strict'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Mounts } from '../server/mounts.ts'
import { Vault } from '../server/vault.ts'
import { AppError, type Draft } from '../shared/model.ts'

const draft: Draft = {
  title: '일정',
  folder: '',
  body: '내일',
  tags: [],
  favorite: false,
  cover: '',
}
const status = (code: number) => (error: unknown) => error instanceof AppError && error.status === code

async function setup(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'kivo-mounts-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, '문서함')
  const docs = join(dir, 'docs')
  const config = join(dir, '설정')
  await mkdir(root)
  await mkdir(docs)
  const base = new Vault(root)
  const source = new Vault(docs)
  return { dir, root, docs, config, base, source, mounts: new Mounts(config) }
}

test('보관함별로 연결을 비공개 파일에 저장하고 원본 ID가 같은 문서를 재시작 후에도 구분한다', async (t) => {
  const { dir, root, docs, config, base, source, mounts } = await setup(t)
  const local = await base.create(draft)
  await copyFile(join(root, '일정.md'), join(docs, '일정.md'))
  const other = join(dir, '기타')
  await mkdir(other)
  const otherVault = new Vault(other)
  await copyFile(join(root, '일정.md'), join(other, '일정.md'))
  await mounts.add(base, source, '팀/문서')
  await mounts.add(base, otherVault, '개인')
  const entries = await mounts.list(base)
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], { id: entries[0].id, folder: '팀/문서', name: 'docs', available: true })
  assert.deepEqual(await mounts.list(otherVault), [])
  assert.deepEqual(
    (await readdir(docs)).map((name) => name.normalize()),
    ['일정.md'],
  )
  assert.equal((await readdir(root)).length, 1)
  const [file] = await readdir(config)
  if (process.platform !== 'win32') assert.equal((await lstat(join(config, file))).mode & 0o777, 0o600)
  const notes = await (await mounts.open(base)).list()
  assert.equal(new Set(notes.map((n) => n.id)).size, 3)
  assert.deepEqual(notes[0], local)
  const reopened = new Mounts(config)
  const view = await reopened.open(new Vault(root))
  assert.deepEqual(await view.list(), notes)
  assert.deepEqual(await reopened.list(base), entries)
  const mounted = notes.find((n) => n.folder === '팀/문서')!
  assert.equal(mounted.id, entries[0].id + '-' + local.id)
  assert.equal(await view.raw(mounted.id), await source.raw(local.id))
  assert.equal(await view.raw(local.id), await base.raw(local.id))
  const edited = await view.update(mounted.id, mounted.version, { ...mounted, body: '오늘' }, false)
  assert.equal(edited.id, mounted.id)
  assert.equal((await source.list())[0].id, local.id)
  assert.equal((await source.list())[0].body, '오늘')
  assert.equal(await otherVault.raw(local.id), await base.raw(local.id))
  assert.deepEqual(await base.list(), [local])
})

test('연결 경로에서 추가·이동·휴지통·복구는 원본에만 적용하며 분리는 파일을 보존한다', async (t) => {
  const { root, docs, base, source, mounts, config } = await setup(t)
  const before = await mounts.open(base)
  await mounts.add(base, source, '업무/docs')
  await assert.rejects(before.create({ ...draft, folder: '업무/docs' }), status(409))
  const view = await mounts.open(base)
  const created = await view.create({ ...draft, folder: '업무/docs/회의록'.normalize('NFD') })
  assert.equal(created.folder, '업무/docs/회의록')
  assert.equal((await source.list())[0].folder, '회의록')
  const moved = await view.update(
    created.id,
    created.version,
    { ...created, folder: '업무/docs' },
    false,
  )
  assert.equal(moved.folder, '업무/docs')
  assert.equal(moved.id, created.id)
  await assert.rejects(view.update(created.id, created.version, created, false), status(409))
  const trashed = await view.update(moved.id, moved.version, moved, true)
  assert.equal(trashed.trashed, true)
  assert.equal(trashed.folder, '업무/docs')
  assert.deepEqual(await (await new Mounts(config).open(base)).list(), [trashed])
  assert.equal((await source.list())[0].trashed, true)
  const restored = await view.update(trashed.id, trashed.version, trashed, false)
  assert.equal(restored.trashed, false)
  const raw = await view.raw(restored.id)
  const [{ id }] = await mounts.list(base)
  await mounts.remove(base, id)
  await assert.rejects(view.update(restored.id, restored.version, restored, false), status(409))
  const detached = await mounts.open(base)
  assert.deepEqual(await detached.list(), [])
  await assert.rejects(detached.raw(restored.id), status(404))
  await assert.rejects(detached.update(restored.id, restored.version, restored, false), status(404))
  await assert.rejects(mounts.remove(base, id), status(404))
  assert.equal(await readFile(join(docs, '일정.md'), 'utf8'), raw)
  assert.deepEqual(await readdir(root), [])
})

test('기본 보관함과 연결 폴더 사이 또는 서로 다른 연결 사이의 이동을 거부한다', async (t) => {
  const { dir, base, source, mounts } = await setup(t)
  const other = join(dir, '메모')
  await mkdir(other)
  await mounts.add(base, source, '자료')
  await mounts.add(base, new Vault(other), '자료2')
  const view = await mounts.open(base)
  const local = await view.create({ ...draft, folder: '자료실' })
  const mounted = await view.create({ ...draft, folder: '자료' })
  for (const [note, folder] of [
    [local, '자료/기록'],
    [mounted, ''],
    [mounted, '자료2'],
  ] as const) {
    await assert.rejects(view.update(note.id, note.version, { ...note, folder }, false), status(409))
  }
  assert.deepEqual(await view.list(), [local, mounted])
  assert.deepEqual(await base.list(), [local])
  assert.deepEqual(await readdir(other), [])
})

test('등록한 옵시디언 링크만 열고 원본과 하위 회의록을 각 경로에서 조회한다', async (t) => {
  const { root, docs, base, source, mounts, config } = await setup(t)
  const minutes = join(docs, '회의록')
  const meeting = await source.create({ ...draft, folder: '회의록' })
  const parent = '20_Work/팀/Projects'
  await mkdir(join(root, parent), { recursive: true })
  const folder = parent + '/name_docs'
  const alias = join(root, folder)
  await symlink(docs, alias)
  await symlink(minutes, join(root, '회의록'))
  await symlink(docs, join(root, '미승인'))
  await symlink(root, join(docs, '역방향'))
  assert.deepEqual(await (await mounts.open(base)).list(), [])
  await assert.rejects(mounts.add(base, source, '회의록'), status(409))
  await assert.rejects(mounts.add(base, new Vault(minutes), '미승인/회의록'), status(409))
  await mounts.add(base, new Vault(await realpath(alias)), folder)
  await mounts.add(base, new Vault(await realpath(join(root, '회의록'))), '회의록')
  const view = await new Mounts(config).open(base)
  const notes = await view.list()
  assert.deepEqual(
    notes.map((n) => n.folder),
    [folder + '/회의록', '회의록'],
  )
  assert.notEqual(notes[0].id, notes[1].id)
  for (const n of notes) assert.equal(await view.raw(n.id), await source.raw(meeting.id))
  await unlink(alias)
  await symlink(minutes, alias)
  assert.equal((await mounts.list(base))[0].available, false)
  assert.deepEqual(await view.list(), [notes[1]])
  await assert.rejects(view.create({ ...draft, folder }), status(409))
  await mounts.remove(base, (await mounts.list(base))[0].id)
  assert.ok((await lstat(alias)).isSymbolicLink())
  assert.equal((await source.list()).length, 1)
})

test('사라진 원본을 새 폴더나 링크로 대체해도 잘못된 위치에 읽고 쓰지 않는다', async (t) => {
  const { dir, root, docs, base, source, mounts, config } = await setup(t)
  await source.create(draft)
  await mounts.add(base, source, '연결')
  const view = await mounts.open(base)
  const [note] = await view.list()
  const moved = join(dir, '이동')
  await rename(docs, moved)
  const verify = async () => {
    const restarted = new Mounts(config)
    assert.equal((await restarted.list(base))[0].available, false)
    assert.deepEqual(await (await restarted.open(base)).list(), [])
    assert.deepEqual(await view.list(), [])
    await assert.rejects(view.raw(note.id), status(409))
    await assert.rejects(view.create({ ...draft, folder: '연결/새 폴더' }), status(409))
    await assert.rejects(view.update(note.id, note.version, note, false), status(409))
    assert.throws(() => view.media('연결/그림.png'), status(409))
    assert.deepEqual(await readdir(root), [])
  }
  await verify()
  await mkdir(docs)
  await writeFile(join(docs, '다른 문서.md'), '새 문서')
  await verify()
  assert.equal((await readdir(docs)).length, 1)
  await rm(docs, { recursive: true })
  await symlink(moved, docs)
  await verify()
  await unlink(docs)
  await rename(moved, docs)
  assert.deepEqual(await view.list(), [note])
  await mkdir(join(root, '연결'))
  assert.equal((await mounts.list(base))[0].available, false)
  await assert.rejects(view.create({ ...draft, folder: '연결' }), status(409))
})

test('겹치는 원본과 가상 경로, 실제 경로 충돌, 경로 이탈을 거부한다', async (t) => {
  const { dir, root, docs, base, source, mounts } = await setup(t)
  await mkdir(join(root, '실제'))
  await mkdir(join(docs, '하위'))
  await writeFile(join(root, '파일'), '')
  await base.create(draft)
  for (const other of [root, dir, join(root, '실제')]) {
    await assert.rejects(mounts.add(base, new Vault(other), '겹침'), status(409))
  }
  for (const folder of ['실제', '파일', '파일/하위', '일정.md', '일정']) {
    await assert.rejects(mounts.add(base, source, folder), status(409))
  }
  const invalid = [
    '',
    '../밖',
    '/절대',
    'C:/경로',
    '안//밖',
    '안/..',
    '.trash',
    '안/.git',
    '안/',
    '안\\밖',
    '가'.repeat(100),
  ]
  for (const path of invalid) await assert.rejects(mounts.add(base, source, path), status(400))
  await mounts.add(base, source, '업무/Docs')
  const other = join(dir, '기타')
  await mkdir(other)
  for (const folder of ['업무', '업무/Docs', '업무/docs', '업무/DOCS/기록']) {
    await assert.rejects(mounts.add(base, new Vault(other), folder.normalize('NFD')), status(409))
  }
  await assert.rejects(mounts.add(base, source, '다른 연결'), status(409))
  await assert.rejects(mounts.add(base, new Vault(join(docs, '하위')), '하위 연결'), status(409))
  const view = await mounts.open(base)
  await assert.rejects(view.create({ ...draft, folder: '업무', title: 'Docs' }), status(409))
  for (const path of invalid) assert.throws(() => view.media(path), status(400))
  assert.throws(() => view.media('업무/Docs/../사진.png'), status(400))
  assert.deepEqual(view.media('업무/Docs/회의록/사진.png'), { vault: source, path: '회의록/사진.png' })
  assert.deepEqual(view.media('업무/Docs2/사진.png'), { vault: base, path: '업무/Docs2/사진.png' })
  await symlink(other, join(docs, '바깥'))
  await symlink(other, join(root, '미등록'))
  assert.throws(() => view.media('업무/Docs/바깥/사진.png'), status(400))
  assert.throws(() => view.media('미등록/사진.png'), status(400))
})

test('같은 문서함에 동시에 등록한 연결을 모두 유지하고 이전 연결 ID는 재사용하지 않는다', async (t) => {
  const { dir, base, mounts, config, source } = await setup(t)
  const other = join(dir, '기타')
  await mkdir(other)
  await Promise.all([
    mounts.add(base, source, '기록'),
    new Mounts(config).add(base, new Vault(other), '참고'),
  ])
  const entries = await mounts.list(base)
  assert.deepEqual(new Set(entries.map((entry) => entry.folder)), new Set(['기록', '참고']))
  const old = await (await mounts.open(base)).create({ ...draft, folder: '기록' })
  await mounts.remove(base, entries.find((entry) => entry.folder === '기록')!.id)
  await mounts.add(base, source, '기록')
  const view = await mounts.open(base)
  await assert.rejects(view.update(old.id, old.version, old, false), status(404))
  assert.notEqual((await view.list())[0].id, old.id)
})

test('열어 둔 기본 문서함이 같은 경로의 새 폴더로 바뀌면 두 위치 모두에 저장하지 않는다', async (t) => {
  const { dir, root, docs, source, base, mounts, config } = await setup(t)
  await mounts.add(base, source, '자료')
  const view = await mounts.open(base)
  await rename(root, join(dir, '이전'))
  await mkdir(root)
  await assert.rejects(view.create(draft), status(409))
  await assert.rejects(view.create({ ...draft, folder: '자료' }), status(409))
  await assert.rejects(new Mounts(config).open(new Vault(root)), status(409))
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await readdir(docs), [])
})

test('연결 설정이 공개되거나 심볼릭 링크로 바뀌면 사용하지 않는다', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX 권한 검사')
  const { config, mounts, base, source, dir } = await setup(t)
  await mounts.add(base, source, '자료')
  const [name] = await readdir(config)
  const file = join(config, name)
  const copy = join(dir, '복사')
  await chmod(file, 0o644)
  await assert.rejects(mounts.open(base), status(409))
  await chmod(file, 0o600)
  await rename(file, copy)
  await symlink(copy, file)
  await assert.rejects(mounts.open(base), status(409))
  await unlink(file)
  await writeFile(file, '{', { mode: 0o600 })
  await assert.rejects(mounts.open(base), status(409))
})

test('재마운트로 디스크 식별자만 바뀌면 같은 inode·생성 시각의 연결을 자동 복구하고 다른 디렉터리는 거부한다', async (t) => {
  const { config, mounts, base, source } = await setup(t)
  await mounts.add(base, source, '자료')
  const [name] = await readdir(config)
  const file = join(config, name)
  const original = JSON.parse(await readFile(file, 'utf8'))
  const oldDevice = (value: string) => value.replace(/^\d+:/, '999999:')
  await writeFile(
    file,
    JSON.stringify({
      baseId: oldDevice(original.baseId),
      entries: original.entries.map((entry: { identity: string }) => ({
        ...entry,
        identity: oldDevice(entry.identity),
      })),
    }),
  )
  assert.equal((await new Mounts(config).list(base))[0].available, true)
  const rebound = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(rebound.baseId, original.baseId)
  assert.equal(rebound.entries[0].identity, original.entries[0].identity)
  if (process.platform !== 'win32') assert.equal((await lstat(file)).mode & 0o777, 0o600)
  await writeFile(
    file,
    JSON.stringify({ ...original, baseId: original.baseId.replace(/:([^:]+)$/, ':0') }),
  )
  await assert.rejects(new Mounts(config).open(base), status(409))
})
