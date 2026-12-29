import { createHash, randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { AppError } from '../shared/model.ts'
import type { Space } from '../shared/spaces.ts'
import { pickedRoot } from './folders.ts'
import { Vault } from './vault.ts'

type Folder = { vault: Vault; name: string }
type Local = { id: string; name: string; kind: 'local' }
type External = { id: string; name: string; kind: 'obsidian'; path: string; identity: string }
type Entry = Local | External
const idPattern = /^[a-f0-9]{32}$/
const maxBytes = 1024 * 1024
const newId = () => randomBytes(16).toString('hex')
const unavailable = () => new AppError(404, '워크스페이스를 찾을 수 없습니다.')
const invalidRegistry = () => new AppError(409, '워크스페이스 목록과 폴더 권한을 확인해 주세요.')

// 여러 Spaces 인스턴스에서 동시에 추가해도 직전 저장본을 읽고 갱신한다.
let writes = Promise.resolve()
function serialize(operation: () => Promise<Space>) {
  const result = writes.then(operation)
  writes = result.then(
    () => {},
    () => {},
  )
  return result
}

function cleanName(input: string) {
  const name = typeof input === 'string' ? input.trim().normalize() : ''
  if (
    !name ||
    name.startsWith('.') ||
    /[/\\\x00-\x1f\x7f]/.test(name) ||
    Buffer.byteLength(name) > 255
  ) {
    throw new AppError(400, '워크스페이스 이름을 확인해 주세요.')
  }
  return name
}

function describe({ id, name, kind }: Space): Space {
  return { id, name, kind }
}

function overlaps(left: string, right: string) {
  const a = left.normalize().toLowerCase() + sep
  const b = right.normalize().toLowerCase() + sep
  return a.startsWith(b) || b.startsWith(a)
}

function sameIdentity(saved: string, current: string) {
  const left = saved.split(':')
  const right = current.split(':')
  return left.length === 3 && right.length === 3 && left[1] === right[1] && left[2] === right[2]
}

async function identity(path: string) {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory()) throw unavailable()
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

function privateAccess(info: Stats) {
  return (info.mode & 0o077) === 0 && (!process.getuid || info.uid === process.getuid())
}

async function checkDirectory(path: string) {
  const info = await lstat(path)
  if (!info.isDirectory() || !privateAccess(info) || (await realpath(path)) !== path)
    throw invalidRegistry()
}

async function ensureDirectory(path: string) {
  if ((await realpath(dirname(path))) !== dirname(path)) throw invalidRegistry()
  await mkdir(path, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  await checkDirectory(path)
}

function parseEntries(raw: string, kind: Entry['kind']): Entry[] {
  const data = JSON.parse(raw)
  if (data?.version !== 1 || !Array.isArray(data.spaces)) throw invalidRegistry()
  const ids = new Set<string>()
  return data.spaces.map((item: Entry) => {
    const { id, name } = item
    if (
      item.kind !== kind ||
      typeof id !== 'string' ||
      !idPattern.test(id) ||
      ids.has(id) ||
      name !== cleanName(name)
    )
      throw invalidRegistry()
    ids.add(id)
    // 문서함 안의 목록은 ID와 이름만 사용한다. 외부 경로는 별도 보호된 목록에서만 복원한다.
    if (item.kind === 'local') return { id, name, kind: item.kind }
    const { path, identity } = item
    if (
      typeof path !== 'string' ||
      !isAbsolute(path) ||
      resolve(path) !== path ||
      typeof identity !== 'string'
    )
      throw invalidRegistry()
    return { id, name, kind: item.kind, path, identity }
  })
}

async function readEntries(path: string, kind: Entry['kind'], updating: boolean): Promise<Entry[]> {
  try {
    await checkDirectory(dirname(path))
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || !privateAccess(info) || info.nlink !== 1 || info.size > maxBytes)
        throw invalidRegistry()
      return parseEntries(await file.readFile('utf8'), kind)
    } finally {
      await file.close()
    }
  } catch (error) {
    // 손상된 목록 때문에 기본 문서함을 막거나, 새 공간을 만들며 기존 목록을 덮어쓰지 않는다.
    if (!updating || (error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw invalidRegistry()
  }
}

async function saveEntries(path: string, entries: Entry[]) {
  const data = JSON.stringify({ version: 1, spaces: entries })
  if (Buffer.byteLength(data) > maxBytes) throw new AppError(413, '워크스페이스 목록이 너무 큽니다.')
  const temp = join(dirname(path), '.' + newId() + '.tmp')
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

export class Spaces {
  private readonly initial: Space
  private readonly vaults = new Map<string, Vault>()

  constructor(
    private readonly vault: Vault,
    name: string,
    private readonly picker?: () => Promise<Folder>,
    private readonly privateDir = join(homedir(), '.kivo'),
    private readonly allowExternal = Boolean(picker),
  ) {
    this.initial = { id: 'default', name, kind: 'default' }
  }

  private async registry(updating = false) {
    const path = this.vault.root
    const root = await realpath(path)
    // The registry belongs to this vault, not to a particular mount instance.
    // Keep the device out of its key so a remount finds the same saved spaces.
    const stable = (await identity(path)).split(':').slice(1).join(':')
    const key = createHash('sha256').update(root).update('\0').update(stable).digest('hex')
    const local = join(root, '.kivo', 'spaces.json')
    const external = join(this.privateDir, 'spaces-' + key + '.json')
    // 로컬 Mac의 폴더 선택 기능 없이 실행한 서버에는 이전에 선택한 폴더도 공개하지 않는다.
    const canPick = this.allowExternal && !overlaps(root, this.privateDir)
    const stored = await readEntries(local, 'local', updating)
    const selected = canPick ? await readEntries(external, 'obsidian', updating) : []
    // 문서함에서 주소를 위조해 이미 연결한 폴더의 요청을 가로채지 못하게 한다.
    const reserved = new Set(selected.map((space) => space.id))
    const locals = stored.filter((space) => !reserved.has(space.id))
    if (updating && locals.length !== stored.length) throw invalidRegistry()
    return { root, local, external, locals, selected, entries: [...locals, ...selected] }
  }

  async list(): Promise<Space[]> {
    const { entries } = await this.registry()
    return [describe(this.initial), ...entries.map(describe)]
  }

  async get(id: string): Promise<Folder> {
    if (id === 'default') return { vault: this.vault, name: this.initial.name }
    if (typeof id !== 'string' || !idPattern.test(id)) throw unavailable()
    const { entries, root, local } = await this.registry()
    const entry = entries.find((space) => space.id === id)
    if (!entry) throw unavailable()
    let path: string
    try {
      if (entry.kind === 'local') {
        path = join(dirname(local), entry.id)
        await checkDirectory(path)
      } else {
        path = await pickedRoot(entry.path)
        if (
          overlaps(root, path) ||
          overlaps(this.privateDir, path) ||
          !sameIdentity(entry.identity, await identity(path))
        )
          throw unavailable()
      }
    } catch {
      throw unavailable()
    }
    const vault = this.vaults.get(path) ?? new Vault(path)
    this.vaults.set(path, vault)
    return { vault, name: entry.name }
  }

  private checkName(name: string, entries: Entry[]) {
    if (
      [this.initial, ...entries].some(
        (space) => space.name.normalize().toLowerCase() === name.toLowerCase(),
      )
    )
      throw new AppError(409, '이미 같은 이름의 워크스페이스가 있습니다.')
  }

  async create(input: string): Promise<Space> {
    const name = cleanName(input)
    return serialize(async () => {
      const { local, locals, entries } = await this.registry(true)
      this.checkName(name, entries)
      const space: Local = { id: newId(), name, kind: 'local' }
      const path = join(dirname(local), space.id)
      await ensureDirectory(dirname(local))
      await mkdir(path, { mode: 0o700 })
      try {
        await saveEntries(local, [...locals, space])
      } catch (error) {
        // 저장에 실패해도 다른 프로세스가 넣은 파일까지 지우지 않는다.
        await rmdir(path).catch(() => {})
        throw error
      }
      return space
    })
  }

  async pick(): Promise<Space> {
    if (!this.picker) throw new AppError(403, '로컬 Mac에서만 폴더를 열 수 있습니다.')
    const folder = await this.picker()
    const name = cleanName(folder.name)
    return serialize(async () => {
      const { root, external, selected, entries } = await this.registry(true)
      const path = await pickedRoot(folder.vault.root)
      if (overlaps(root, this.privateDir) || overlaps(path, this.privateDir) || overlaps(root, path))
        throw new AppError(409, '다른 워크스페이스와 겹치지 않는 폴더를 선택해 주세요.')
      const key = await identity(path)
      for (const entry of selected) {
        if (entry.kind !== 'obsidian') continue
        if (entry.path === path && entry.identity === key) return describe(entry)
        if (overlaps(entry.path, path)) throw new AppError(409, '이미 연결된 폴더와 겹칩니다.')
      }
      this.checkName(name, entries)
      await folder.vault.list()
      if ((await identity(path)) !== key) throw unavailable()
      const space: External = { id: newId(), name, kind: 'obsidian', path, identity: key }
      await ensureDirectory(this.privateDir)
      await saveEntries(external, [...selected, space])
      this.vaults.set(path, folder.vault)
      return describe(space)
    })
  }
}
