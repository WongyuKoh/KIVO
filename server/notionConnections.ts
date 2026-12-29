import { randomUUID } from 'node:crypto'
import { AppError } from '../shared/model.ts'
import type { NotionSpace } from '../shared/notion.ts'
import { NotionUnauthorized, restoreRest, type SavedRest } from './notionApi.ts'
import { restoreMcpSession, type SavedMcp } from './notionMcpClient.ts'
import { readNotionWorkspace } from './notionMcpReader.ts'
import { createNotionStore } from './notionStore.ts'

type Auth = { kind: 'mcp'; value: SavedMcp } | { kind: 'rest'; value: SavedRest }
type Connection = ReturnType<typeof restoreRest> | Awaited<ReturnType<typeof readNotionWorkspace>>
export type Login = (save: (auth: Auth) => Promise<void>) => Promise<Connection>
type Saved = { bot: string; space: NotionSpace; auth: Auth }
type Entry = { saved: Saved; open: () => Promise<Connection> }
const maxConnections = 32
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const storageError = () => new AppError(503, 'Notion 연결 저장소의 파일과 접근 권한을 확인해 주세요.')

function describe(id: string, connection: Connection): NotionSpace {
  return {
    id,
    name: connection.name,
    sections: 'sections' in connection ? connection.sections : undefined,
    search: 'search' in connection ? connection.search : undefined,
    database: 'database' in connection && connection.database ? true : undefined,
  }
}

function parse(value: unknown): Saved {
  const { bot, space, auth } = value as Saved
  const { id, name, sections, search, database } = space
  if (
    typeof bot !== 'string' ||
    !uuid.test(bot) ||
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof name !== 'string' ||
    !name ||
    (sections !== undefined &&
      (!Array.isArray(sections) || sections.some((s) => typeof s !== 'string'))) ||
    (search !== undefined && typeof search !== 'boolean') ||
    (database !== undefined && typeof database !== 'boolean') ||
    (auth.kind !== 'mcp' && auth.kind !== 'rest')
  )
    throw storageError()
  // Only these fields may be exposed on the workspace list.
  return { bot, space: { id, name, sections, search, database }, auth }
}

export function createNotionConnections(directory?: string) {
  const store = directory ? createNotionStore(directory) : undefined
  const entries = new Map<string, Entry>()
  let loading: Promise<void> | undefined
  let writes = Promise.resolve()

  function serialize<T>(operation: () => Promise<T>) {
    const result = writes.then(operation)
    writes = result.then(
      () => {},
      () => {},
    )
    return result
  }

  // Publish changes to the running server only after the snapshot is durable.
  async function save(id: string, next?: Saved) {
    if (!store) return
    const records = new Map(Array.from(entries, ([key, entry]) => [key, entry.saved]))
    if (next) records.set(id, next)
    else records.delete(id)
    try {
      await store.save([...records.values()])
    } catch {
      throw storageError()
    }
  }

  function rotate(entry: Entry, auth: Auth) {
    return serialize(async () => {
      const { id } = entry.saved.space
      // A late refresh must never restore a removed or replaced credential.
      if (get(id) !== entry) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
      const next = { ...entry.saved, auth }
      await save(id, next)
      entry.saved = next
    })
  }

  function restore(saved: Saved): Entry {
    const { auth, bot } = saved
    if (auth.kind === 'rest') {
      const connection = restoreRest(auth.value, (value) => rotate(entry, { kind: 'rest', value }))
      if (connection.bot !== bot) throw storageError()
      const entry = { saved, open: async () => connection }
      return entry
    }
    // Listing workspaces needs no network. Share the first tool discovery per account.
    const session = restoreMcpSession(auth.value, (value) => rotate(entry, { kind: 'mcp', value }))
    let opening: Promise<Connection> | undefined
    const entry: Entry = {
      saved,
      open() {
        opening ??= readNotionWorkspace(session)
          .then((connection) => {
            if (connection.bot !== bot) throw new NotionUnauthorized()
            return connection
          })
          .catch((error) => {
            opening = undefined
            throw error
          })
        return opening
      },
    }
    return entry
  }

  async function load() {
    try {
      if (!store) return
      const records = await store.load()
      if (records.length > maxConnections) throw storageError()
      const restored = records.map((value) => restore(parse(value)))
      const ids = new Set(restored.map((entry) => entry.saved.space.id))
      const bots = new Set(restored.map((entry) => entry.saved.bot))
      if (ids.size !== restored.length || bots.size !== restored.length) throw storageError()
      for (const entry of restored) entries.set(entry.saved.space.id, entry)
    } catch {
      loading = undefined
      throw storageError()
    }
  }

  function get(id: string) {
    const entry = entries.get(id)
    if (!entry) throw new AppError(404, 'Notion 워크스페이스를 다시 연결해 주세요.')
    return entry
  }

  function disconnect(id: string, expected?: Entry) {
    return serialize(async () => {
      if (expected && entries.get(id) !== expected) return
      get(id)
      await save(id)
      entries.delete(id)
    })
  }

  return {
    ready: () => (loading ??= load()),
    list: () => Array.from(entries.values(), (entry) => entry.saved.space),
    disconnect,
    async register(login: Login) {
      let active: Entry | undefined
      let initial: Auth | undefined
      const connection = await login(async (auth) => {
        if (active) await rotate(active, auth)
        else initial = auth
      })
      return serialize(async () => {
        if (!initial) throw storageError()
        const { bot } = connection
        const previous = [...entries.values()].find((entry) => entry.saved.bot === bot)
        if (!previous && entries.size >= maxConnections) {
          throw new AppError(409, '연결한 Notion 워크스페이스를 정리한 뒤 다시 시도해 주세요.')
        }
        const id = previous?.saved.space.id ?? randomUUID()
        const saved = { bot, space: describe(id, connection), auth: initial }
        initial = undefined
        await save(id, saved)
        active = { saved, open: async () => connection }
        entries.set(id, active)
        return { id, name: connection.name }
      })
    },
    async read<T>(id: string, run: (connection: Connection) => Promise<T>) {
      const entry = get(id)
      try {
        const connection = await entry.open()
        if (get(id) !== entry) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
        const result = await run(connection)
        if (get(id) !== entry) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
        return result
      } catch (error) {
        if (error instanceof NotionUnauthorized) await disconnect(id, entry)
        throw error
      }
    },
  }
}
