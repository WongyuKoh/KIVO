import { createHash, randomBytes } from 'node:crypto'
import { accessSync, constants, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { AppError, type Draft, type Note } from '../shared/model.ts'
import { Vault } from './vault.ts'

interface Mount {
  id: string
  folder: string
  root: string
  identity: string
  link?: string
}

const queues = new Map<string, Promise<void>>()

// 연결 변경과 저장이 교차해 이전 연결이나 기본 보관함에 쓰지 않도록 한다.
function run<T>(base: Vault, operation: () => Promise<T>) {
  const key = identity(base.root)
  const result = (queues.get(key) ?? Promise.resolve()).then(() => {
    if (identity(base.root) !== key) throw changed()
    return operation()
  })
  const finish = () => {
    if (queues.get(key) === tail) queues.delete(key)
  }
  const tail = result.then(finish, finish)
  queues.set(key, tail)
  return result
}

function changed() {
  return new AppError(409, '폴더 연결이 변경되었거나 사용할 수 없습니다. 다시 불러오세요.')
}

function conflict() {
  return new AppError(409, '이미 사용 중인 경로입니다. 다른 폴더를 선택해 주세요.')
}

function safePath(path: string) {
  if (typeof path !== 'string' || /^[a-z]:/i.test(path))
    throw new AppError(400, '상대 경로를 입력해 주세요.')
  const normalized = path.normalize()
  for (const part of normalized.split('/')) {
    if (
      !part.trim() ||
      part.startsWith('.') ||
      /[\\\x00-\x1f]/.test(part) ||
      Buffer.byteLength(part) > 255
    )
      throw new AppError(400, '폴더 또는 파일 이름을 확인해 주세요.')
  }
  return normalized
}

const key = (path: string) => path.normalize().toLowerCase()

function inside(parent: string, path: string) {
  const dir = key(parent)
  const child = key(path)
  return child === dir || child.startsWith(dir.endsWith('/') ? dir : dir + '/')
}

function overlaps(a: string, b: string) {
  return inside(a, b) || inside(b, a)
}

// st_dev can change when a network-backed folder is remounted, while the inode
// and birth time still identify the same directory. Never ignore the latter.
function sameIdentity(saved: string, current: string) {
  const left = saved.split(':')
  const right = current.split(':')
  return left.length === 3 && right.length === 3 && left[1] === right[1] && left[2] === right[2]
}

function currentIdentity(path: string) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!info?.isDirectory()) return
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

function identity(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat?.isDirectory()) throw changed()
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
}

// 중간 경로는 링크를 따라가지 않는다. 마지막 항목만 명시적으로 선택한 원본과 대조한다.
function destination(base: string, folder: string) {
  let dir = base
  const target = join(base, folder)
  for (const part of folder.split('/')) {
    dir = join(dir, part)
    const info = lstatSync(dir, { throwIfNoEntry: false })
    if (
      dir === target &&
      Buffer.byteLength(part) <= 252 &&
      lstatSync(dir + '.md', { throwIfNoEntry: false })
    )
      throw conflict()
    if (!info) return
    if (dir !== target && info.isDirectory()) continue
    if (dir === target && info.isSymbolicLink()) return readlinkSync(dir)
    throw conflict()
  }
}

function available(base: string, mount: Mount) {
  const { root, folder, link } = mount
  try {
    if (!sameIdentity(mount.identity, identity(root)) || realpathSync.native(root) !== root) return false
    accessSync(root, constants.R_OK | constants.X_OK)
    if (destination(base, folder) !== link) return false
    return !link || realpathSync.native(join(base, folder)) === root
  } catch {
    return false
  }
}

function wrap(mount: Mount | undefined, note: Note): Note {
  if (!mount) return note
  return {
    ...note,
    id: mount.id + '-' + note.id,
    folder: [mount.folder, note.folder].filter(Boolean).join('/'),
  }
}

function stamp(dir: string, file: string) {
  const parent = lstatSync(dir, { throwIfNoEntry: false })
  if (!parent) return
  const uid = process.getuid?.()
  if (
    !parent.isDirectory() ||
    (uid !== undefined && (parent.uid !== uid || (parent.mode & 0o022) !== 0))
  )
    throw changed()
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!info) return
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    (uid !== undefined && (info.uid !== BigInt(uid) || (info.mode & 0o077n) !== 0n))
  )
    throw changed()
  return [info.dev, info.ino, info.ctimeNs, info.size].join(':')
}

function parseConfig(data: string, root: string, baseId: string): Mount[] {
  try {
    const config = JSON.parse(data)
    if (!sameIdentity(config.baseId, baseId) || !Array.isArray(config.entries)) throw changed()
    const entries: Mount[] = []
    for (const entry of config.entries) {
      if (
        typeof entry.id !== 'string' ||
        !/^[a-f0-9]{32}$/.test(entry.id) ||
        !isAbsolute(entry.root) ||
        safePath(entry.folder) !== entry.folder ||
        (entry.link !== undefined && typeof entry.link !== 'string') ||
        typeof entry.identity !== 'string' ||
        overlaps(root, entry.root) ||
        entries.some((item) => item.id === entry.id || overlaps(item.folder, entry.folder))
      )
        throw changed()
      entries.push(entry)
    }
    return entries
  } catch {
    throw new AppError(409, '문서함이 바뀌었거나 폴더 연결 설정이 올바르지 않습니다.')
  }
}

export class Mounts {
  private readonly dir: string
  private readonly vaults = new Map<string, Vault>()

  constructor(
    configRoot = join(homedir(), '.kivo', 'mounts'),
    private readonly enabled = true,
  ) {
    this.dir = resolve(configRoot)
  }

  private async load(base: Vault) {
    const path = base.root
    const baseId = identity(path)
    const root = realpathSync.native(path)
    const file = join(this.dir, createHash('sha256').update(root).digest('hex') + '.json')
    let revision = this.enabled && stamp(this.dir, file)
    const check = () => {
      if (
        revision !== (this.enabled && stamp(this.dir, file)) ||
        baseId !== identity(path) ||
        realpathSync.native(path) !== root
      )
        throw changed()
    }
    let entries: Mount[] = []
    if (revision) {
      const data = await readFile(file, {
        flag: constants.O_RDONLY | constants.O_NOFOLLOW,
        encoding: 'utf8',
      })
      entries = parseConfig(data, root, baseId)
    }
    const save = async (next: Mount[]) => {
      if (!this.enabled) throw changed()
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      check()
      const temp = file + '.' + randomBytes(16).toString('hex') + '.tmp'
      try {
        await writeFile(temp, JSON.stringify({ baseId, entries: next }), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        })
        check()
        await rename(temp, file)
        revision = this.enabled && stamp(this.dir, file)
      } finally {
        await unlink(temp).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    }
    if (revision) {
      let rebound = false
      entries = entries.map((entry) => {
        const current = currentIdentity(entry.root)
        if (!current || !sameIdentity(entry.identity, current) || entry.identity === current)
          return entry
        rebound = true
        return { ...entry, identity: current }
      })
      if (rebound) await save(entries)
    }
    check()
    return { root, entries, check, save }
  }

  async list(base: Vault) {
    const { root, entries } = await this.load(base)
    return entries.map((entry) => ({
      id: entry.id,
      folder: entry.folder,
      name: basename(entry.root).normalize(),
      available: available(root, entry),
    }))
  }

  async add(base: Vault, source: Vault, folder: string): Promise<void> {
    folder = safePath(folder)
    const sourceId = identity(source.root)
    const path = realpathSync.native(source.root)
    await run(base, async () => {
      const { root, entries, save } = await this.load(base)
      if (overlaps(root, path)) throw conflict()
      const link = destination(root, folder)
      for (const entry of entries) {
        if (overlaps(folder, entry.folder) || (!(link && entry.link) && overlaps(path, entry.root)))
          throw conflict()
      }
      const id = randomBytes(16).toString('hex')
      const mount = { id, folder, root: path, identity: sourceId, link }
      if (!available(root, mount)) throw changed()
      await save([...entries, mount])
      this.vaults.set(id, source)
    })
  }

  async remove(base: Vault, id: string): Promise<void> {
    await run(base, async () => {
      const { entries, save } = await this.load(base)
      const next = entries.filter((entry) => entry.id !== id)
      if (next.length === entries.length) throw new AppError(404, '폴더 연결을 찾을 수 없습니다.')
      await save(next)
      this.vaults.delete(id)
    })
  }

  async open(base: Vault) {
    const { root, entries, check } = await this.load(base)
    const vault = (entry?: Mount) => {
      if (!entry) return base
      if (!available(root, entry)) throw changed()
      let source = this.vaults.get(entry.id)
      if (!source || source.root !== entry.root) {
        source = new Vault(entry.root)
        this.vaults.set(entry.id, source)
      }
      return source
    }
    const byId = (id: string) => {
      const match = /^([a-f0-9]{32})-([a-f0-9]{32})$/.exec(id)
      if (!match) return { entry: undefined, native: id }
      const entry = entries.find((item) => item.id === match[1])
      if (!entry) throw new AppError(404, '문서를 찾을 수 없습니다.')
      return { entry, native: match[2] }
    }
    const route = (path: string) => {
      const entry = entries.find((item) => inside(item.folder, path))
      return {
        entry,
        path: entry ? path.split('/').slice(entry.folder.split('/').length).join('/') : path,
      }
    }
    const target = (draft: Draft) => {
      const { entry, path } = route(draft.folder === '' ? '' : safePath(draft.folder))
      if (!entry) {
        const title = [path, draft.title].filter(Boolean).join('/')
        if (
          entries.some((item) => inside(title + '.md', item.folder) || key(title) === key(item.folder))
        )
          throw conflict()
      }
      return { entry, draft: { ...draft, folder: path } }
    }

    return {
      folders: entries.filter((entry) => available(root, entry)).map((entry) => entry.folder),
      async list() {
        check()
        const notes = await base.list()
        for (const entry of entries) {
          try {
            const items = await vault(entry).list()
            for (const note of items) notes.push(wrap(entry, note))
          } catch (error) {
            if (available(root, entry)) throw error
          }
        }
        check()
        return notes
      },
      async raw(id: string) {
        check()
        const { entry, native } = byId(id)
        return vault(entry).raw(native)
      },
      async create(draft: Draft) {
        return run(base, async () => {
          check()
          const next = target(draft)
          return wrap(next.entry, await vault(next.entry).create(next.draft))
        })
      },
      async update(id: string, version: string, draft: Draft, trashed: boolean) {
        return run(base, async () => {
          check()
          const { entry, native } = byId(id)
          const next = target(draft)
          if (next.entry !== entry)
            throw new AppError(409, '연결 폴더와 다른 문서함 사이로 문서를 옮길 수 없습니다.')
          return wrap(entry, await vault(entry).update(native, version, next.draft, trashed))
        })
      },
      media(path: string) {
        check()
        const target = route(safePath(path))
        const source = vault(target.entry)
        const relative = safePath(target.path)
        let current = source.root
        for (const part of relative.split('/')) {
          current = join(current, part)
          const info = lstatSync(current, { throwIfNoEntry: false })
          if (!info) break
          if (info.isSymbolicLink()) throw new AppError(400, '심볼릭 링크를 열 수 없습니다.')
        }
        return { vault: source, path: relative }
      },
    }
  }
}
