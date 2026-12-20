import { AppError } from '../shared/model.ts'
import type { NotionPage } from '../shared/notion.ts'
import { checkToolLimit, NotionQueryLimit, queryTool, type McpSession } from './notionMcpClient.ts'

type Json = Record<string, unknown>

const sections = ['recent', 'favorites', 'shared', 'private']
const emoji = new RegExp('^\\p{RGI_Emoji}$', 'v')
const rowLimit = 15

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
  if (response.isError || response.error) {
    checkToolLimit(response.structuredContent)
    invalid()
  }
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

function page(value: unknown): NotionPage[] {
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
  const entry: NotionPage = { id: pageId, title: label(item.title) || '제목 없음', url }
  if (typeof icon === 'string' && emoji.test(icon)) entry.icon = icon
  return [entry]
}

function timestamp(value: unknown) {
  const text = label(value)
  if (
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(text) &&
    Number.isFinite(Date.parse(text))
  )
    return text
}

function inSource(item: Json, sourceId: string) {
  for (const url of [item.parent_data_source_url, item.data_source_url]) {
    if (url !== undefined && id(label(url).match(/^collection:\/\/(.+)$/)?.[1]) !== sourceId)
      return false
  }
  return [object(item.parent).data_source_id, item.data_source_id].every(
    (parent) => parent === undefined || id(parent) === sourceId,
  )
}

function meetingDate(item: Json) {
  for (const name of ['날짜', '일시', '회의 날짜', '회의 일시', 'Date', 'Meeting Date', 'date']) {
    const value = item[name] ?? item['date:' + name + ':start']
    const date = timestamp(object(value).start ?? object(value).start_date ?? value)
    if (date) return date
  }
}

function databasePages(data: Json, sourceId: string) {
  if (!Array.isArray(data.results) || !inSource(data, sourceId)) invalid()
  const pages = data.results.slice(0, rowLimit).flatMap((value) => {
    const item = object(value)
    if (!inSource(item, sourceId)) return []
    // Rows mode uses property names as keys. Only read display fields, never arbitrary text columns.
    const title =
      item.title ?? item.Meeting ?? item.제목 ?? item.이름 ?? item.회의명 ?? item.Name ?? item.Title
    const mention = label(title).match(
      /<mention-date\s+[^<>]*?\bstart=["'](\d{4}-\d{2}-\d{2})["'][^<>]*\/>/i,
    )
    const date = timestamp(mention?.[1]) ?? meetingDate(item)
    const display = mention ? label(title).replace(mention[0], '').trim() : label(title)
    const [entry] = page({ ...item, title: date ? display.replace(/\s*▸\s*$/, '') : display })
    if (!entry) return []
    const updated = timestamp(item.page_last_edited_at ?? item.last_edited_time)
    if (updated) entry.updated = updated
    const place =
      item.장소 ??
      item['회의 장소'] ??
      item.회의실 ??
      item.Location ??
      item.Place ??
      item.태그 ??
      item.Tags ??
      item.Tag
    const first = Array.isArray(place) ? place[0] : place
    const tag = label(object(first).name ?? first)
    return [{ ...entry, ...(date && { date }), ...(tag && { tag }) }]
  })
  // Neither rows mode nor workspace search provides a continuation cursor.
  return { pages, nextCursor: null }
}

function appearance(data: Json) {
  const icon = object(data.icon)
  const cover = object(data.cover)
  const url = label(object(cover.external).url)
  return {
    ...(icon.type === 'emoji' &&
      typeof icon.emoji === 'string' &&
      emoji.test(icon.emoji) && { icon: icon.emoji }),
    ...(cover.type === 'external' &&
      /^https:\/\/www\.notion\.(?:so|com)\/images\/page-cover\/[\w-]+\.(?:jpe?g|webp|png)$/i.test(
        url,
      ) && { cover: url }),
  }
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
    checkToolLimit(data)
    if (data.error || data.object === 'error') invalid()
    return data
  }

  const rows = tools.has(queryTool) && session.supportsDataSource(queryTool)
  const sourceSearch = search && session.supportsDataSource(search) ? search : undefined
  let retryRowsAt = 0
  async function database(value: unknown) {
    const sourceId = id(value)
    if (!sourceId) throw new AppError(400, 'Notion 데이터 소스 ID를 확인해 주세요.')
    const data_source_url = 'collection://' + sourceId
    if (rows && Date.now() >= retryRowsAt) {
      try {
        const result = await call(queryTool, {
          data: { mode: 'rows', data_source_url, limit: rowLimit },
        })
        return databasePages(result, sourceId)
      } catch (error) {
        if (!(error instanceof NotionQueryLimit) || !sourceSearch) throw error
        retryRowsAt = Date.now() + error.seconds * 1000
      }
    }
    if (!sourceSearch) throw new AppError(403, '이 연결에서는 Notion 데이터베이스를 조회할 수 없습니다.')
    const result = await call(sourceSearch, {
      data_source_url,
      query: '',
      sort: 'last_edited',
      page_size: rowLimit,
      max_highlight_length: 0,
    })
    if (result.type && result.type !== 'workspace_search') invalid()
    // Some plans drop the sort. Never accept a dropped source constraint.
    if (result.notices && /data[ _-]?source/i.test(JSON.stringify(result.notices))) invalid()
    return databasePages(result, sourceId)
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
    search: !!search,
    database: rows || sourceSearch ? database : undefined,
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
      const data = await call(fetch, { id: pageId })
      return { ...pageBody(data), ...appearance(data) }
    },
  }
}
