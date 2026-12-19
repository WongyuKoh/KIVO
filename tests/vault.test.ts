import assert from 'node:assert/strict'
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from 'yaml'
import { Vault } from '../server/vault.ts'
import { AppError, asDraft, type Draft } from '../shared/model.ts'

const draft: Draft = {
  title: '아이디어',
  folder: '',
  tags: ['기록', '책/추천'],
  favorite: true,
  cover: 'forest',
  body: '\n# 첫 문서\n\n---\n- [ ] 읽기\n',
}

async function setup(t: TestContext, samples: Draft[] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'kivo-vault-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, '보관함')
  const vault = new Vault(root)
  await vault.init(samples)
  return { dir, root, vault }
}

const status = (code: number) => (error: unknown) => error instanceof AppError && error.status === code

test('처음에만 예시를 넣고 휴지통 보관 중이거나 외부에서 비워도 다시 만들지 않는다', async (t) => {
  const { root, vault } = await setup(t, [draft])
  const [note] = await vault.list()
  assert.deepEqual(asDraft(note), draft)
  const trashed = await vault.update(note.id, note.version, draft, true)
  await assert.rejects(readFile(join(root, '아이디어.md')), { code: 'ENOENT' })
  const reopened = new Vault(root)
  await reopened.init([draft])
  assert.deepEqual(await reopened.list(), [trashed])
  const restored = await reopened.update(trashed.id, trashed.version, draft, false)
  assert.equal(restored.id, note.id)
  assert.equal(restored.trashed, false)
  await unlink(join(root, '아이디어.md'))
  await reopened.init([draft])
  assert.deepEqual(await reopened.list(), [])
})

test('중첩 폴더와 제목을 바꾸고 재시작해도 원문과 ID가 유지된다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create(draft)
  const changed = { ...draft, folder: '연구/나무', title: '가을', body: '한 줄\n\n', tags: ['풍경'] }
  const moved = await vault.update(note.id, note.version, changed, false)
  assert.deepEqual(asDraft(moved), changed)
  assert.equal(moved.id, note.id)
  assert.notEqual(moved.version, note.version)
  await assert.rejects(readFile(join(root, '아이디어.md')), { code: 'ENOENT' })
  const raw = await readFile(join(root, '연구', '나무', '가을.md'), 'utf8')
  assert.ok(raw.startsWith('---\n'))
  assert.ok(raw.endsWith('---\n' + changed.body))
  assert.equal(await vault.raw(note.id), raw)
  const reopened = new Vault(root)
  await reopened.init([draft])
  assert.deepEqual(await reopened.list(), [moved])
  const edited = await reopened.update(note.id, moved.version, { ...changed, body: '' }, false)
  assert.equal(edited.body, '')
  assert.deepEqual(await reopened.list(), [edited])
})

test('외부 마크다운을 읽을 때는 파일을 건드리지 않고 편집할 때 기존 YAML 속성을 보존한다', async (t) => {
  const { dir } = await setup(t)
  const root = join(dir, '기존 자료')
  const folder = '업무'.normalize('NFD')
  const path = join(root, folder, '진행.md'.normalize('NFD'))
  await mkdir(join(root, folder), { recursive: true })
  const raw =
    '\uFEFF---\r\nid: other-app\r\nowner: {name: 민지, projects: [1, 2]}\r\ntags: [회고, 기획]\r\nfavorite: true\r\n---\r\n\r\n내용\r\n'
  await writeFile(path, raw)
  const vault = new Vault(root)
  await vault.init([draft])
  const list = await vault.list()
  assert.equal(list.length, 1)
  const [note] = list
  assert.deepEqual(asDraft(note), {
    title: '진행',
    folder: '업무',
    tags: ['회고', '기획'],
    favorite: true,
    cover: '',
    body: '\r\n내용\r\n',
  })
  assert.equal(await vault.raw(note.id), raw)
  const edited = await vault.update(
    note.id,
    note.version,
    { ...note, body: '편집', tags: ['새 태그'] },
    false,
  )
  assert.equal(edited.id, note.id)
  const source = await readFile(path, 'utf8')
  const metadata = parse(source.split('---\n')[1])
  assert.deepEqual(metadata.owner, { name: '민지', projects: [1, 2] })
  assert.equal(metadata.id, 'other-app')
  assert.deepEqual(metadata.tags, ['새 태그'])
  assert.deepEqual(await vault.list(), [edited])
})

test('메타데이터가 없는 문서의 변경도 즉시 반영하며 오래된 버전으로는 쓸 수 없다', async (t) => {
  const { root, vault } = await setup(t)
  const path = join(root, '평문.MD')
  const body = '---\n인용문\n---\n본문'
  await writeFile(path, body)
  const [external] = await vault.list()
  assert.equal(external.body, body)
  assert.equal(external.title, '평문')
  assert.equal(await new Vault(root).raw(external.id), body)
  await writeFile(path, '외부 변경')
  await assert.rejects(vault.update(external.id, external.version, draft, false), status(409))
  assert.equal(await vault.raw(external.id), '외부 변경')
  const [latest] = await vault.list()
  const saved = await vault.update(latest.id, latest.version, { ...latest, body: '내부 변경' }, false)
  assert.equal(saved.id, external.id)
  assert.equal(await readFile(path, 'utf8'), await vault.raw(saved.id))
  await rename(path, join(root, '바뀐 제목.md'))
  const [renamed] = await vault.list()
  assert.equal(renamed.id, saved.id)
  assert.equal(renamed.title, '바뀐 제목')
  await assert.rejects(vault.update(saved.id, saved.version, draft, false), status(409))
})

test('다른 편집기가 앞부분까지 덮어써도 같은 문서를 찾고 충돌을 알린다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create(draft)
  await writeFile(join(root, '아이디어.md'), '새 원문')
  await assert.rejects(vault.update(note.id, note.version, draft, false), status(409))
  assert.equal(await vault.raw(note.id), '새 원문')
})

test('동시에 같은 버전을 수정하면 한 건만 저장되고 다른 요청은 409를 받는다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create(draft)
  const first = vault.update(note.id, note.version, { ...draft, body: 'PC' }, false)
  const second = new Vault(root).update(note.id, note.version, { ...draft, body: '휴대폰' }, false)
  await Promise.all([first, assert.rejects(second, status(409))])
  assert.deepEqual(await vault.list(), [await first])
  assert.equal((await first).body, 'PC')
})

test('중복 생성·이동·복원에서 기존 파일을 덮지 않고 같은 이름의 휴지통 항목을 구분한다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create(draft)
  const next = { ...draft, folder: '개인' }
  const other = await vault.create(next)
  await assert.rejects(vault.create(draft), status(409))
  await assert.rejects(vault.update(other.id, other.version, draft, false), status(409))
  assert.deepEqual(
    (await vault.list()).find((item) => item.id === other.id),
    other,
  )
  const deleted = await vault.update(note.id, note.version, draft, true)
  const replacement = await vault.create({ ...draft, body: '다른 파일' })
  await assert.rejects(vault.update(deleted.id, deleted.version, draft, false), status(409))
  assert.deepEqual(
    (await vault.list()).find((item) => item.id === replacement.id),
    replacement,
  )
  await vault.update(replacement.id, replacement.version, replacement, true)
  assert.equal((await vault.list()).filter((item) => item.trashed).length, 2)
  const restored = await vault.update(deleted.id, deleted.version, draft, false)
  assert.deepEqual(asDraft(restored), draft)
  assert.ok((await readdir(root, { recursive: true })).every((path) => !path.endsWith('.tmp')))
})

test('같은 메타데이터가 든 파일을 복사해도 개별 편집할 수 있다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create({ ...draft, title: 'B' })
  await copyFile(join(root, 'B.md'), join(root, 'A.md'))
  const copy = (await vault.list()).find((item) => item.title === 'A')!
  assert.notEqual(copy.id, note.id)
  await vault.update(copy.id, copy.version, { ...copy, body: '복사본' }, false)
  assert.deepEqual(
    (await vault.list()).find((item) => item.id === note.id),
    note,
  )
})

test('원본 폴더에 쓰기 권한이 없으면 이동을 취소하고 원본만 남긴다', async (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0)
    return t.skip('폴더 쓰기 제한이 적용되지 않음')
  const { root, vault } = await setup(t)
  const note = await vault.create({ ...draft, folder: '읽기 전용' })
  const dir = join(root, note.folder)
  await chmod(dir, 0o500)
  try {
    await assert.rejects(vault.update(note.id, note.version, draft, false), { code: 'EACCES' })
    assert.deepEqual(await vault.list(), [note])
  } finally {
    await chmod(dir, 0o700)
  }
})

test('영문 대소문자만 바꾸어도 변경한 파일명과 ID가 유지된다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create({ ...draft, title: 'Kivo' })
  const changed = await vault.update(note.id, note.version, { ...draft, title: 'KIVO' }, false)
  assert.equal(changed.id, note.id)
  assert.equal(changed.title, 'KIVO')
  assert.deepEqual(
    (await readdir(root)).filter((file) => file.endsWith('.md')),
    ['KIVO.md'],
  )
  assert.deepEqual(await vault.list(), [changed])
})

test('경로 이탈과 숨김 경로, 잘못된 입력을 거부한다', async (t) => {
  const { vault } = await setup(t)
  for (const folder of [
    '../탈출',
    '안/../밖',
    '/절대',
    'C:/절대',
    '안//밖',
    '안\\밖',
    '.trash',
    '안/.git',
    '안/',
  ]) {
    await assert.rejects(vault.create({ ...draft, folder }), status(400))
  }
  for (const title of [' ', '..', '가/나', '가\\나', '\0', '.숨김', '가'.repeat(100)]) {
    await assert.rejects(vault.create({ ...draft, title }), status(400))
  }
  await assert.rejects(vault.create({ ...draft, tags: [1] } as unknown as Draft), status(400))
  await assert.rejects(vault.raw('../탈출'), status(404))
  assert.deepEqual(await vault.list(), [])
})

test('문서를 연 뒤 상위 폴더를 링크로 바꿔도 원본을 읽거나 변경할 수 없다', async (t) => {
  const { root, dir, vault } = await setup(t)
  const note = await vault.create({ ...draft, folder: '글/메모' })
  const before = await vault.raw(note.id)
  const moved = join(dir, '이동')
  await rename(join(root, '글'), moved)
  await symlink(moved, join(root, '글'), 'dir')
  await assert.rejects(vault.raw(note.id), status(404))
  await assert.rejects(vault.update(note.id, note.version, draft, false), status(404))
  assert.equal(await readFile(join(moved, '메모', '아이디어.md'), 'utf8'), before)
})

test('파일·폴더·보관함 자체의 심볼릭 링크로 다른 위치에 접근할 수 없다', async (t) => {
  const { root, dir, vault } = await setup(t)
  const outside = join(dir, '외부')
  await mkdir(outside)
  const file = join(outside, '원본.md')
  await writeFile(file, '보존')
  const folder = join(root, '바깥')
  await symlink(outside, folder, 'dir')
  await symlink(file, join(root, '아이디어.md'), 'file')
  assert.deepEqual(await vault.list(), [])
  await assert.rejects(vault.create({ ...draft, folder: '바깥/추가' }), status(400))
  await assert.rejects(vault.create(draft), status(409))
  await assert.rejects(new Vault(folder).init([draft]), status(400))
  assert.equal(await readFile(file, 'utf8'), '보존')
  assert.deepEqual(
    (await readdir(outside)).map((name) => name.normalize()),
    ['원본.md'],
  )
})

test('1MB 제한을 본문과 YAML의 UTF-8 바이트 수에 적용한다', async (t) => {
  const { root, vault } = await setup(t)
  const note = await vault.create(draft)
  const large = { ...draft, body: '한'.repeat(350_000) }
  await assert.rejects(vault.create(large), status(413))
  await assert.rejects(
    vault.update(note.id, note.version, { ...draft, body: 'a'.repeat(1024 * 1024) }, false),
    status(413),
  )
  await writeFile(join(root, '초과.md'), large.body)
  assert.deepEqual(await vault.list(), [note])
})
