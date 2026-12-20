import { isUtf8 } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { AppError, type Draft, type Note } from '../shared/model.ts'

const maxBytes = 1024 * 1024
const trash = '.trash'
const idPattern = /^[0-9a-f]{32}$/
const queues = new Map<string, Promise<void>>()

interface Entry {
  path: string
  raw: string
  metadata: Document
  note: Note
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function conflict() {
  return new AppError(409, '문서가 변경되었습니다. 최신 내용을 확인해 주세요.')
}

function validate(draft: Draft, trashed: boolean) {
  if (
    !draft ||
    typeof draft.title !== 'string' ||
    typeof draft.folder !== 'string' ||
    typeof draft.body !== 'string' ||
    typeof draft.cover !== 'string' ||
    typeof draft.favorite !== 'boolean' ||
    typeof trashed !== 'boolean' ||
    !Array.isArray(draft.tags) ||
    !draft.tags.every((tag) => typeof tag === 'string')
  ) {
    throw new AppError(400, '문서 형식이 올바르지 않습니다.')
  }
  if (/^[a-z]:\//i.test(draft.folder)) throw new AppError(400, '상대 경로를 입력해 주세요.')
  const folders = draft.folder ? draft.folder.normalize().split('/') : []
  const filename = draft.title.normalize() + '.md'
  for (const part of [...folders, filename]) {
    if (
      !part.trim() ||
      part.startsWith('.') ||
      /[\/\\\x00-\x1f]/.test(part) ||
      Buffer.byteLength(part) > 255
    ) {
      throw new AppError(400, '제목 또는 폴더 이름을 확인해 주세요.')
    }
  }
  if (!draft.title.trim()) throw new AppError(400, '제목을 입력해 주세요.')
  return { folders, filename }
}

export async function checkDirectory(path: string) {
  if (!(await lstat(path)).isDirectory()) {
    throw new AppError(400, '심볼릭 링크나 파일을 폴더로 사용할 수 없습니다.')
  }
}

// 대소문자를 구분하지 않는 볼륨에서 제목의 대소문자만 바꾼 경우를 확인한다.
async function sameFile(source: string, target: string) {
  if (source === target) return true
  if (source.normalize().toLowerCase() !== target.normalize().toLowerCase()) return false
  try {
    const [before, after] = await Promise.all([lstat(source), lstat(target)])
    return before.isFile() && before.nlink === 1 && before.dev === after.dev && before.ino === after.ino
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

// 목적지를 먼저 확보한다. 원본을 지울 수 없으면 방금 만든 파일만 되돌린다.
async function publish(temp: string, target: string, source?: string) {
  const pending = await lstat(temp)
  await link(temp, target)
  if (!source) return
  try {
    await unlink(source)
  } catch (error) {
    const current = await lstat(target)
    if (
      current.dev === pending.dev &&
      current.ino === pending.ino &&
      current.mtimeMs === pending.mtimeMs
    ) {
      await unlink(target)
    }
    throw error
  }
}

// 하위 경로는 한 단계씩 검사해 링크를 따라 폴더를 만들지 않는다.
export async function ensureDirectory(root: string, parts: string[]) {
  let path = root
  await checkDirectory(path)
  for (const part of parts) {
    path = join(path, part)
    try {
      await mkdir(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      await checkDirectory(path)
    }
  }
  return path
}

function parse(raw: string) {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(raw)
  if (header?.index === 0) {
    const metadata = parseDocument(header[1], { intAsBigInt: true })
    if (!metadata.errors.length && (isMap(metadata.contents) || metadata.contents === null)) {
      return { metadata, body: raw.slice(header[0].length) }
    }
  }
  // 일반 마크다운의 구분선이나 잘못된 YAML까지 본문으로 보존한다.
  return { metadata: new Document(), body: raw }
}

function readTags(value: unknown): string[] {
  if (typeof value === 'string')
    return value
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean)
  if (!isSeq(value)) return []
  return value.items.flatMap((item) =>
    isScalar(item) && typeof item.value === 'string' ? [item.value] : [],
  )
}

function serialize(id: string, draft: Draft, previous?: Entry) {
  const metadata = previous?.metadata.clone() ?? new Document()
  metadata.set('kivoId', id)
  if (!previous || !isDeepStrictEqual(previous.note.tags, draft.tags)) {
    const current = metadata.get('tags')
    const tags = metadata.createNode(draft.tags)
    if (isSeq(current)) current.items = tags.items
    else metadata.set('tags', tags)
  }
  if (!previous || previous.note.favorite !== draft.favorite) metadata.set('favorite', draft.favorite)
  if (draft.cover !== (previous?.note.cover ?? '')) metadata.set('cover', draft.cover)
  const raw = `---\n${metadata.toString()}---\n${draft.body}`
  if (Buffer.byteLength(raw) > maxBytes) throw new AppError(413, '문서 크기는 1MB 이하여야 합니다.')
  return raw
}

export class Vault {
  readonly root: string
  private ids = new Map<string, string>()
  private cache = new Map<string, { stamp: string; entry: Entry }>()

  constructor(root: string) {
    this.root = resolve(root)
  }

  // 같은 보관함의 읽기도 이동 중인 두 경로를 동시에 보지 않도록 순서를 맞춘다.
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = (queues.get(this.root) ?? Promise.resolve()).then(operation)
    const finish = () => {
      if (queues.get(this.root) === tail) queues.delete(this.root)
    }
    const tail = result.then(finish, finish)
    queues.set(this.root, tail)
    return result
  }

  async init(samples: Draft[]): Promise<void> {
    return this.run(async () => {
      await mkdir(this.root, { recursive: true })
      await checkDirectory(this.root)
      // 빈 휴지통도 이미 초기화된 보관함의 표시로 남긴다.
      const empty = (await readdir(this.root)).every((name) => name === '.DS_Store')
      await ensureDirectory(this.root, [trash])
      if (empty) {
        for (const draft of samples) await this.save(draft, false)
      }
    })
  }

  async list(): Promise<Note[]> {
    return this.run(async () => (await this.scan()).map((entry) => entry.note))
  }

  async create(draft: Draft): Promise<Note> {
    return this.run(() => this.save(draft, false))
  }

  async update(id: string, version: string, draft: Draft, trashed: boolean): Promise<Note> {
    return this.run(async () => {
      const previous = await this.find(id)
      if (previous.note.version !== version) throw conflict()
      return this.save(draft, trashed, previous)
    })
  }

  async raw(id: string): Promise<string> {
    return this.run(async () => (await this.find(id)).raw)
  }

  private async find(id: string) {
    // 자동 저장 때마다 모든 문서를 다시 읽지 않는다. 경로가 바뀌면 전체를 확인한다.
    for (const [name, knownId] of this.ids) {
      if (knownId !== id) continue
      const known = await this.readKnown(join(this.root, name))
      if (known?.note.id === id) return known
      break
    }
    const entry = (await this.scan()).find((entry) => entry.note.id === id)
    if (!entry) throw new AppError(404, '문서를 찾을 수 없습니다.')
    return entry
  }

  private async readKnown(path: string) {
    try {
      let dir = this.root
      for (const part of relative(this.root, path).split(sep)) {
        if (!(await lstat(dir)).isDirectory()) return
        dir = join(dir, part)
      }
      return await this.read(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ELOOP') throw error
    }
  }

  private async scan() {
    const entries: Entry[] = []
    const nextCache = new Map<string, { stamp: string; entry: Entry }>()
    const walk = async (dir: string) => {
      await checkDirectory(dir)
      for (const item of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, item.name)
        if (item.name.startsWith('.') && path !== join(this.root, trash)) continue
        if (dir === join(this.root, trash) && !(item.isDirectory() && idPattern.test(item.name)))
          continue
        if (item.isDirectory()) await walk(path)
        if (item.isFile() && /\.md$/i.test(item.name)) {
          // Only cache reads for listing. Save conflict checks always read fresh bytes.
          try {
            const info = await lstat(path, { bigint: true })
            if (!info.isFile()) continue
            const stamp = [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':')
            const known = this.cache.get(path)
            const entry = known?.stamp === stamp ? known.entry : await this.read(path)
            if (!entry) continue
            nextCache.set(path, { stamp, entry })
            entries.push({ ...entry, note: { ...entry.note } })
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
          }
        }
      }
    }
    await walk(this.root)
    this.cache = nextCache
    // 복사본보다 기존 경로의 ID를, 임시 ID보다 파일에 저장한 ID를 우선한다.
    const priority = ({ path, note, metadata }: Entry) =>
      (metadata.get('kivoId') === note.id ? 2 : 0) +
      (this.ids.get(relative(this.root, path).normalize()) === note.id ? 1 : 0)
    entries.sort((a, b) => priority(b) - priority(a))
    const used = new Set<string>()
    for (const entry of entries) {
      const { note, path } = entry
      while (used.has(note.id))
        note.id = hash(note.id + relative(this.root, path).normalize()).slice(0, 32)
      used.add(note.id)
    }
    this.ids = new Map(entries.map(({ path, note }) => [relative(this.root, path).normalize(), note.id]))
    return entries
  }

  private async read(path: string): Promise<Entry | undefined> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > maxBytes) return
      const data = await file.readFile()
      if (data.length > maxBytes || !isUtf8(data)) return
      const raw = data.toString()
      const { metadata, body } = parse(raw)
      const name = relative(this.root, path).normalize()
      const parts = name.split(sep)
      const trashed = parts[0] === trash
      if (trashed) parts.splice(0, 2)
      const title = parts.pop()!.slice(0, -3)
      const id = metadata.get('kivoId')
      const cover = metadata.get('cover')
      const note: Note = {
        // 외부 편집기가 YAML을 지운 경우에도 같은 경로의 열린 문서를 추적한다.
        id:
          typeof id === 'string' && idPattern.test(id)
            ? id
            : (this.ids.get(name) ?? hash(`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`).slice(0, 32)),
        version: hash(`${name}\0${stat.ino}\0${stat.mtimeMs}\0${raw}`),
        updated: stat.mtime.toISOString(),
        title,
        folder: parts.join('/'),
        body,
        trashed,
        tags: readTags(metadata.get('tags')),
        favorite: metadata.get('favorite') === true,
        cover: typeof cover === 'string' ? cover : '',
      }
      return { path, raw, metadata, note }
    } finally {
      await file.close()
    }
  }

  private async save(draft: Draft, trashed: boolean, previous?: Entry): Promise<Note> {
    const { folders, filename } = validate(draft, trashed)
    const id = previous?.note.id ?? randomBytes(16).toString('hex')
    const raw = serialize(id, draft, previous)
    const parts = trashed ? [trash, id, ...folders] : folders
    const dir = await ensureDirectory(this.root, parts)
    const unchanged =
      previous &&
      dirname(previous.path).normalize() === dir.normalize() &&
      previous.note.title === draft.title.normalize()
    const target = unchanged ? previous.path : join(dir, filename)
    const temp = join(dir, `.kivo-${randomBytes(16).toString('hex')}.tmp`)
    const file = await open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(raw)
        await file.sync()
      } finally {
        await file.close()
      }
      if (previous && (await this.readKnown(previous.path))?.note.version !== previous.note.version) {
        throw conflict()
      }
      if (previous && (await sameFile(previous.path, target))) {
        // macOS는 다른 파일로 교체할 때 기존 이름의 대소문자를 유지한다.
        if (previous.path !== target) await rename(previous.path, target)
        await rename(temp, target)
      } else {
        await publish(temp, target, previous?.path)
      }
      const entry = await this.read(target)
      if (!entry) throw conflict()
      if (previous) this.ids.delete(relative(this.root, previous.path).normalize())
      this.ids.set(relative(this.root, entry.path).normalize(), id)
      return entry.note
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') throw new AppError(409, '이 폴더에 같은 이름의 문서가 있습니다.')
      if (code === 'ENOENT' || code === 'ELOOP') throw conflict()
      throw error
    } finally {
      await unlink(temp).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
}
