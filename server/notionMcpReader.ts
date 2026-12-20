import { AppError } from '../shared/model.ts'
import type { NotionPage } from '../shared/notion.ts'

type Json = Record<string, unknown>
type McpSession = {
  workspaceId?: string
  workspaceName?: string
  botId?: string
  tools: () => Promise<string[]>
  call: (name: string, args: Json) => Promise<unknown>
}
type Page = NotionPage & { icon?: string }

const sections = ['recent', 'favorites', 'shared', 'private']
const emoji = new RegExp('^\\p{RGI_Emoji}$', 'v')

function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function label(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function id(value: unknown) {
  if (typeof value !== 'string') return
  const key = value.toLowerCase()
  if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)) return key
  if (/^[a-f0-9]{32}$/.test(key)) {
    return [key.slice(0, 8), key.slice(8, 12), key.slice(12, 16), key.slice(16, 20), key.slice(20)].join(
      '-',
    )
  }
}

function cursor(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 8192
}

function invalid(): never {
  throw new AppError(502, 'Notion 응답을 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.')
}

async function request<T>(run: () => Promise<T>) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof AppError) throw error
    invalid()
  }
}

// Notion may return the same result twice, as structured data and as JSON text.
function payload(result: unknown) {
  const response = object(result)
  if (response.isError || response.error) invalid()
  if (response.structuredContent) return object(response.structuredContent)
  if (!Array.isArray(response.content)) invalid()
  for (const block of response.content.map(object)) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    const text = block.text.trim()
    if (text.startsWith('<page') && text.endsWith('</page>')) return { text }
    if (!text.startsWith('{')) continue
    try {
      // Search may append a note about connected sources after the JSON.
      return object(JSON.parse(text.slice(0, text.lastIndexOf('}') + 1)))
    } catch {
      invalid()
    }
  }
  invalid()
}

function pageLink(value: unknown) {
  const link = URL.parse(label(value))
  if (
    link &&
    link.protocol === 'https:' &&
    !link.username &&
    !link.password &&
    !link.port &&
    /(^|\.)notion\.(so|com)$/.test(link.hostname)
  ) {
    return link
  }
}

function page(value: unknown): Page[] {
  const item = object(value)
  const type = item.type ?? item.object ?? object(item.metadata).type
  if ((type && type !== 'page') || item.in_trash || item.archived) return []

  // Sidebar entries can identify the page only by its Notion URL.
  const link = pageLink(item.url)
  const pathId = id(
    link?.pathname.match(/[-/]([a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/?$/i)?.[1],
  )
  const pageId = id(item.id) ?? id(link?.searchParams.get('p')) ?? pathId
  if (!pageId) return []
  const url =
    link && pageId === pathId ? link.origin + link.pathname : 'https://app.notion.com/p/' + pageId
  const icon = typeof item.icon === 'string' ? item.icon : object(item.icon).emoji
  const entry: Page = { id: pageId, title: label(item.title) || '제목 없음', url }
  if (typeof icon === 'string' && emoji.test(icon)) entry.icon = icon
  return [entry]
}

function pageBody(data: Json) {
  const metadata = object(data.metadata)
  const type = metadata.type ?? data.type
  if (type && type !== 'page') throw new AppError(404, 'Notion 페이지가 없거나 접근할 수 없습니다.')
  const truncated = [data, metadata].some(
    (item) =>
      item.truncated === true ||
      (typeof item.unknown_block_count === 'number' && item.unknown_block_count > 0) ||
      (Array.isArray(item.unknown_block_ids) && item.unknown_block_ids.length > 0),
  )
  if (typeof data.markdown === 'string') return { markdown: data.markdown, truncated }
  const text = data.text
  if (typeof text !== 'string') invalid()

  // The hosted tool wraps the body with the ancestor path and database properties.
  // Leave literal tags in an unwrapped Markdown document alone.
  if (!/<page(?:\s|>)|<properties>|<ancestor-path>|^<content>|^<blank-page\s*\/>/.test(text)) {
    return { markdown: text, truncated }
  }
  const properties = text.indexOf('</properties>')
  const start = text.indexOf('<content>', properties)
  const end = text.lastIndexOf('</content>')
  if (start >= 0 && end > start) {
    const markdown = text.slice(start + '<content>'.length, end).replace(/^\r?\n|\r?\n$/g, '')
    return { markdown, truncated }
  }
  if (/<blank-page\s*\/>/.test(text)) return { markdown: '', truncated }
  if (start >= 0 || text.includes('<properties>') || text.includes('<ancestor-path>')) invalid()
  return { markdown: text, truncated }
}

export async function readNotionWorkspace(session: McpSession) {
  const tools = new Set(await request(() => session.tools()))
  const fetch = ['notion-fetch', 'fetch'].find((name) => tools.has(name))
  const search = ['notion-search', 'search'].find((name) => tools.has(name))
  const list = tools.has('notion-list-pages')
  if (!fetch || (!list && !search)) {
    throw new AppError(403, 'Notion에서 페이지 목록과 본문 읽기 권한을 확인해 주세요.')
  }
  async function call(name: string, args: Json) {
    const data = payload(await request(() => session.call(name, args)))
    if (data.error || data.object === 'error') invalid()
    return data
  }

  let bot = id(session.botId) ?? id(session.workspaceId)
  let name = label(session.workspaceName)
  if (!bot || !name) {
    let self: Json = {}
    if (tools.has('notion-get-self')) self = await call('notion-get-self', {})
    else if (!bot) self = object((await call(fetch, { id: 'self' })).self)
    const workspace = object(self.workspace)
    if (session.workspaceId && workspace.id && id(session.workspaceId) !== id(workspace.id)) invalid()
    bot ??= id(workspace.id)
    name ||= label(workspace.name)
  }
  if (!bot) invalid()

  return {
    bot,
    name: name || 'Notion',
    sections: list ? [...sections] : [],
    async pages(start: unknown, query = '', source = 'recent') {
      if (start !== undefined && !cursor(start)) {
        throw new AppError(400, '페이지 목록 위치를 확인해 주세요.')
      }
      if (typeof query !== 'string' || !sections.includes(source)) {
        throw new AppError(400, 'Notion 검색어나 페이지 목록을 확인해 주세요.')
      }
      const term = query.trim()
      if (term || !list) {
        if (!search) throw new AppError(403, '이 연결에서는 Notion 검색을 사용할 수 없습니다.')
        if (start !== undefined) throw new AppError(400, '검색에는 페이지 위치를 지정할 수 없습니다.')
        const data = await call(search, {
          query: term,
          page_size: 50,
          ...(!term && { sort: 'last_edited' }),
        })
        if (!Array.isArray(data.results)) invalid()
        return { pages: data.results.flatMap(page), nextCursor: null }
      }
      const data = await call('notion-list-pages', { source, ...(start && { cursor: start }) })
      const entries = data.pages ?? data.results ?? data.items
      if (!Array.isArray(entries)) invalid()
      const nextCursor = data.nextCursor ?? data.next_cursor ?? null
      if (nextCursor !== null && (!cursor(nextCursor) || nextCursor === start)) invalid()
      return { pages: entries.flatMap(page), nextCursor }
    },
    async markdown(value: unknown) {
      const pageId = id(value)
      if (!pageId) throw new AppError(400, 'Notion 페이지 ID를 확인해 주세요.')
      return pageBody(await call(fetch, { id: pageId }))
    },
  }
}
