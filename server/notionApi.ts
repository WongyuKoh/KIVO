import { AppError } from '../shared/model.ts'
import type { NotionPage } from '../shared/notion.ts'

const api = 'https://api.notion.com/v1'
const maxBytes = 8 * 1024 * 1024
const uuid = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i
type Json = Record<string, unknown>
type ReadPath = 'search' | `pages/${string}/markdown`
type OAuth = { clientId: string; secret: string; redirect: string }

function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function label(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function id(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) return
  const key = value.toLowerCase()
  if (key.length === 36) return key
  return [key.slice(0, 8), key.slice(8, 12), key.slice(12, 16), key.slice(16, 20), key.slice(20)].join(
    '-',
  )
}

function invalid(): never {
  throw new AppError(502, 'Notion 응답을 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.')
}

function cursor(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 8192
}

function token(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value)
}

function page(value: unknown): NotionPage[] {
  const item = object(value)
  if (item.object !== 'page' || item.in_trash) return []
  const pageId = id(item.id)
  if (!pageId) invalid()
  const props = Object.values(object(item.properties)).map(object)
  const parts = props.find((prop) => prop.type === 'title' || prop.id === 'title')?.title
  const title = Array.isArray(parts)
    ? parts
        .map((part) => {
          const text = object(part).plain_text
          return typeof text === 'string' ? text : ''
        })
        .join('')
        .trim()
    : ''
  const parentId = id(object(item.parent).page_id)
  const link = URL.parse(label(item.url))
  const url =
    link &&
    link.protocol === 'https:' &&
    !link.username &&
    !link.password &&
    /(^|\.)notion\.(so|com)$/.test(link.hostname)
      ? link.href
      : 'https://app.notion.com/p/' + pageId
  const icon = object(item.icon)
  const emoji = icon.type === 'emoji' ? label(icon.emoji) : ''
  const updated = label(item.last_edited_time)
  return [
    {
      id: pageId,
      title: title || '제목 없음',
      url,
      parentId,
      icon: emoji && emoji.length <= 32 ? emoji : undefined,
      updated: Number.isFinite(Date.parse(updated)) ? updated : undefined,
    },
  ]
}

// Keep Notion errors (including response bodies) separate from KIVO login failures.
export class NotionUnauthorized extends AppError {
  constructor() {
    super(403, 'Notion 인증이 만료되었거나 유효하지 않습니다. 다시 연결해 주세요.')
  }
}

async function readJson(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) invalid()
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    length += value.length
    if (length > maxBytes) {
      await reader.cancel()
      throw new AppError(502, 'Notion 응답이 너무 큽니다.')
    }
    chunks.push(value)
  }
  return object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}

export class NotionLimit extends AppError {
  constructor(readonly seconds: number) {
    super(429, 'Notion 요청이 많습니다. 잠시 후 다시 시도해 주세요.')
  }
}

// Each connection has its own rate budget, including the wait requested by Notion.
function transport() {
  let retryAt = 0
  let reset = 0
  let remaining = 0
  return async (path: ReadPath | 'users/me' | 'oauth/token', authorization: string, body?: Json) => {
    const now = Date.now()
    if (retryAt > now) throw new NotionLimit(Math.ceil((retryAt - now) / 1000))
    if (reset <= now) {
      reset = now + 60_000
      remaining = 180
    }
    if (!remaining) throw new NotionLimit(Math.ceil((reset - now) / 1000))
    remaining--
    try {
      const response = await fetch(api + '/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: authorization,
          'Notion-Version': '2026-12-01',
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      })
      if (response.ok) return await readJson(response)
      if (path === 'oauth/token' && response.status === 400) {
        const error = await readJson(response)
        if (error.error === 'invalid_grant' || error.code === 'invalid_grant')
          throw new NotionUnauthorized()
        throw new AppError(400, 'Notion OAuth 앱 설정을 확인해 주세요.')
      }
      await response.body?.cancel()
      switch (response.status) {
        case 400:
          throw new AppError(400, 'Notion 요청을 확인하고 다시 시도해 주세요.')
        case 401:
          throw new NotionUnauthorized()
        case 403:
          throw new AppError(403, 'Notion에서 페이지 공유와 읽기 권한을 확인해 주세요.')
        case 404:
          throw new AppError(404, 'Notion 페이지가 없거나 접근할 수 없습니다.')
        case 429:
        case 529: {
          const wait = Number(response.headers.get('retry-after'))
          const seconds = Number.isSafeInteger(wait) && wait > 0 ? wait : 1
          retryAt = Math.max(retryAt, Date.now() + seconds * 1000)
          throw new NotionLimit(seconds)
        }
        default:
          invalid()
      }
    } catch (err) {
      if (err instanceof AppError) throw err
      if (err instanceof Error && err.name === 'TimeoutError') {
        throw new AppError(504, 'Notion 응답 시간이 초과되었습니다.')
      }
      invalid()
    }
  }
}

type Send = ReturnType<typeof transport>
export type SavedRest = {
  bot: string
  name: string
  access: string
  refresh?: string
  clientId?: string
}
type Save = (value: SavedRest) => Promise<void>

async function exchange(send: Send, config: OAuth, grant: Json): Promise<SavedRest> {
  const auth = Buffer.from(config.clientId + ':' + config.secret).toString('base64')
  const data = await send('oauth/token', 'Basic ' + auth, grant)
  const bot = id(data.bot_id)
  if (!bot || !token(data.access_token)) invalid()
  return {
    bot,
    clientId: config.clientId,
    name: label(data.workspace_name),
    access: data.access_token,
    refresh: token(data.refresh_token) ? data.refresh_token : undefined,
  }
}

function connection(send: Send, credentials: SavedRest, save: Save, config?: OAuth) {
  let refreshing: Promise<void> | undefined
  let unsaved: SavedRest | undefined

  async function rotate() {
    if (!config || !credentials.refresh) throw new AppError(503, 'Notion OAuth 앱 설정을 확인해 주세요.')
    if (!unsaved) {
      const next = await exchange(send, config, {
        grant_type: 'refresh_token',
        refresh_token: credentials.refresh,
      })
      if (next.bot !== credentials.bot) invalid()
      next.refresh ??= credentials.refresh
      next.name ||= credentials.name
      unsaved = next
    }
    await save(unsaved)
    credentials = unsaved
    unsaved = undefined
  }

  function refresh() {
    refreshing ??= rotate().finally(() => {
      refreshing = undefined
    })
    return refreshing
  }

  async function read(path: ReadPath, body?: Json) {
    if (refreshing || unsaved) await refresh()
    const original = credentials
    try {
      return await send(path, 'Bearer ' + original.access, body)
    } catch (err) {
      if (!(err instanceof NotionUnauthorized) || !original.refresh) throw err
      // Refresh tokens rotate. Concurrent 401s share one exchange and retry only once.
      if (credentials === original) await refresh()
      return send(path, 'Bearer ' + credentials.access, body)
    }
  }
  return {
    bot: credentials.bot,
    name: credentials.name || 'Notion',
    async pages(start: unknown, query?: string) {
      if (start !== undefined && !cursor(start))
        throw new AppError(400, '페이지 목록 위치를 확인해 주세요.')
      const data = await read('search', {
        filter: { property: 'object', value: 'page' },
        page_size: 100,
        query: query || undefined,
        start_cursor: start,
      })
      if (!Array.isArray(data.results) || typeof data.has_more !== 'boolean') invalid()
      let nextCursor: string | null = null
      if (data.has_more) {
        if (!cursor(data.next_cursor)) invalid()
        nextCursor = data.next_cursor
      }
      return { pages: data.results.flatMap(page), nextCursor }
    },
    async markdown(value: string) {
      const pageId = id(value)
      if (!pageId) throw new AppError(400, 'Notion 페이지 ID를 확인해 주세요.')
      const data = await read(`pages/${pageId}/markdown`)
      if (typeof data.markdown !== 'string' || typeof data.truncated !== 'boolean') invalid()
      return { markdown: data.markdown, truncated: data.truncated }
    },
  }
}

export function restoreRest(value: unknown, save: Save) {
  const { bot, name, access, refresh, clientId } = object(value)
  if (
    typeof bot !== 'string' ||
    id(bot) !== bot ||
    typeof name !== 'string' ||
    !token(access) ||
    (refresh !== undefined && (!token(refresh) || !clientId)) ||
    (clientId !== undefined && !token(clientId))
  )
    invalid()
  const secret = process.env.KIVO_NOTION_CLIENT_SECRET?.trim()
  const redirect = process.env.KIVO_NOTION_REDIRECT_URI?.trim()
  const config =
    clientId && clientId === process.env.KIVO_NOTION_CLIENT_ID?.trim() && secret && redirect
      ? { clientId, secret, redirect }
      : undefined
  return connection(transport(), { bot, name, access, refresh, clientId }, save, config)
}

export async function connectToken(value: unknown, name: unknown, save: Save) {
  const access = label(value)
  if (!token(access) || (name !== undefined && (typeof name !== 'string' || name.length > 200))) {
    throw new AppError(400, 'Notion 토큰과 워크스페이스 이름을 확인해 주세요.')
  }
  const send = transport()
  const user = await send('users/me', 'Bearer ' + access)
  const bot = id(user.id)
  if (!bot || user.object !== 'user') invalid()
  const workspace = label(object(user.bot).workspace_name) || label(name)
  const credentials = { bot, name: workspace.includes(access) ? '' : workspace, access }
  await save(credentials)
  return connection(send, credentials, save)
}

export async function connectOAuth(config: OAuth, code: string, save: Save) {
  const send = transport()
  const credentials = await exchange(send, config, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.redirect,
  })
  await save(credentials)
  return connection(send, credentials, save, config)
}
