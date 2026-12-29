import { AppError } from '../shared/model.ts'
import type { NotionPage } from '../shared/notion.ts'
import { checkToolLimit, NotionQueryLimit, queryTool, type McpSession } from './notionMcpClient.ts'

type Json = Record<string, unknown>

const sections = ['recent', 'favorites', 'shared', 'private']
const emoji = new RegExp('^\\p{RGI_Emoji}$', 'v')
const rowLimit = 15

type DatabaseView = {
  type?: string
  name?: string
  displayProperties?: string[]
  groupBy?: { property: string; propertyType?: string }
  sorts?: { property: string; direction: 'ascending' | 'descending' }[]
}
type DatabaseInfo = { source?: string; title?: string; view?: DatabaseView }
type RowProperty = { name: string; values: string[] }
export type NotionFile = { kind: 'data'; mimeType: string; data: Buffer } | { kind: 'link'; url: string }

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
  const entry: NotionPage = { id: pageId, title: plainRowTitle(label(item.title)) || '제목 없음', url }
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

const rowDateTag = /<(?:mention-date|date)\b[^<>]*?\bstart=["']([^"']+)["'][^<>]*?\/>/i

function unescapeMarkdown(text: string) {
  return text.replace(/\\([!"#$%&'()*+,\-.\/:;<=>?@[\\\]^_`{|}~])/g, '$1')
}

// Rows mode can expose Notion's rich-text representation as a plain string.
// Keep only the readable title, including when a date tag sits beside a dash.
function plainRowTitle(value: string) {
  let text = value
  let match: RegExpExecArray | null
  while ((match = rowDateTag.exec(text))) {
    const before = text.slice(0, match.index)
    const after = text.slice(match.index + match[0].length)
    const left = before.replace(/\s*[-–—•·▸‣]\s*$/, '')
    const right = after.replace(/^\s*[-–—•·▸‣]\s*/, '')
    if (left !== before) text = left + ' ' + right.trimStart()
    else if (right !== after) text = before + ' ' + right
    else text = before + ' ' + after
  }
  return unescapeMarkdown(text)
    .replace(/\s*[-–—•·▸]?\s*‣\s*[-–—•·▸]?\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tagText(value: unknown): string {
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = tagText(item)
      if (text) return text
    }
    return ''
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return ''
    if (text.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) return tagText(parsed)
      } catch {
        // A normal tag may start with a bracket without being JSON.
      }
    }
    return unescapeMarkdown(text)
  }
  const name = object(value).name
  return typeof name === 'string' ? unescapeMarkdown(name.trim()) : ''
}

function displayValues(value: unknown): string[] {
  if (Array.isArray(value)) {
    if (
      value.length &&
      value.every(
        (item) => typeof item === 'string' && /^(?:user|group|agent|collection):\/\//.test(item),
      )
    ) {
      if (value.every((item) => typeof item === 'string' && item.startsWith('user://')))
        return [`사용자 ${value.length}명`]
      if (value.every((item) => typeof item === 'string' && item.startsWith('group://'))) return ['그룹']
      if (value.every((item) => typeof item === 'string' && item.startsWith('agent://')))
        return ['에이전트']
      return ['데이터 소스']
    }
    return value.flatMap(displayValues).slice(0, 12)
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return []
    if (text.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) return displayValues(parsed)
      } catch {
        // A plain label may start with a bracket without being JSON.
      }
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)*notion\.(?:so|com)\//i.test(text)) return [text]
    if (text.startsWith('user://')) return ['사용자']
    if (text.startsWith('group://')) return ['그룹']
    if (text.startsWith('agent://')) return ['에이전트']
    if (text.startsWith('collection://')) return ['데이터 소스']
    return [text.slice(0, 500)]
  }
  if (value && typeof value === 'object') {
    const item = object(value)
    const text = label(item.start ?? item.start_date ?? item.name)
    if (text) return [text.slice(0, 500)]
  }
  return []
}

function parseView(raw: string): DatabaseView | undefined {
  if (raw.length > 100_000) return
  let value: Json
  try {
    value = object(JSON.parse(raw))
  } catch {
    return
  }
  const view: DatabaseView = {}
  const type = label(value.type)
  if (/^[a-z_-]{1,32}$/i.test(type)) view.type = type
  const name = label(value.name)
  if (name && name.length <= 200) view.name = name
  if (Array.isArray(value.displayProperties)) {
    const properties = value.displayProperties
      .filter(
        (item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 200,
      )
      .slice(0, 100)
    if (properties.length) view.displayProperties = [...new Set(properties)]
  }
  const group = object(value.groupBy)
  if (typeof group.property === 'string' && group.property.length <= 200) {
    view.groupBy = {
      property: group.property,
      ...(typeof group.propertyType === 'string' &&
        group.propertyType.length <= 40 && {
          propertyType: group.propertyType,
        }),
    }
  }
  if (Array.isArray(value.sorts)) {
    const sorts = value.sorts.slice(0, 20).flatMap((item) => {
      const sort = object(item)
      if (
        typeof sort.property !== 'string' ||
        !sort.property ||
        sort.property.length > 200 ||
        (sort.direction !== 'ascending' && sort.direction !== 'descending')
      )
        return []
      return [{ property: sort.property, direction: sort.direction as 'ascending' | 'descending' }]
    })
    if (sorts.length) view.sorts = sorts
  }
  return Object.keys(view).length ? view : undefined
}

function databaseViews(text: string) {
  const views: DatabaseView[] = []
  for (const match of text.matchAll(/<view\b[^>]*>([\s\S]*?)<\/view>/g)) {
    if (views.length >= 32) break
    const view = parseView(match[1].trim())
    if (view) views.push(view)
  }
  return views
}

function databasePages(data: Json, sourceId: string, info?: DatabaseInfo) {
  if (!Array.isArray(data.results) || !inSource(data, sourceId)) invalid()
  const pages = data.results.slice(0, rowLimit).flatMap((value) => {
    const item = object(value)
    if (!inSource(item, sourceId)) return []
    // Rows mode uses property names as keys. Prefer the title column of the active view.
    const preferred = info?.view?.displayProperties?.[0]
    const known = [
      'title',
      '제목',
      '이름',
      '공고명',
      '회의명',
      '문서명',
      '작업명',
      '프로젝트명',
      'Meeting',
      'Name',
      'Title',
    ]
    const titleKey = [preferred, ...known].find(
      (name): name is string => typeof name === 'string' && Object.hasOwn(item, name),
    )
    const rawTitle = titleKey ? (displayValues(item[titleKey])[0] ?? '') : ''
    const dateTag = rawTitle.match(rowDateTag)
    const date = timestamp(dateTag?.[1]) ?? meetingDate(item)
    const [entry] = page({ ...item, title: plainRowTitle(rawTitle) })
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
    const tag = tagText(place)
    const properties: RowProperty[] = []
    const cells: Record<string, string[]> = {}
    for (const name of info?.view?.displayProperties ?? []) {
      if (name === 'url' || name.startsWith('date:')) continue
      const raw = name === titleKey ? entry.title : (item[name] ?? item['date:' + name + ':start'])
      const values = [...new Set(displayValues(raw))].slice(0, 8)
      cells[name] = values
      if (name !== titleKey && values.length && !(date && values.every((value) => value === date)))
        properties.push({ name, values })
    }
    const groupName = info?.view?.groupBy?.property
    const groupValues = groupName
      ? [...new Set(displayValues(item[groupName] ?? item['date:' + groupName + ':start']))].slice(0, 8)
      : []
    return [
      {
        ...entry,
        ...(date && { date }),
        ...(tag && { tag }),
        ...(properties.length && { properties }),
        ...(Object.keys(cells).length && { cells }),
        ...(groupValues.length && { groupValues }),
      },
    ]
  })
  // Neither rows mode nor workspace search provides a continuation cursor.
  return { pages, nextCursor: null, ...(info?.view && { view: info.view }) }
}

const fileBlockReference = /^notion-file-block:\/\/[a-f0-9-]{32,36}\/[a-f0-9-]{32,36}(?:\?[^\s<>"']*)?$/i
const inlineFileMime =
  /^(?:image\/(?:png|jpeg|webp|gif|avif|bmp)|video\/(?:mp4|webm|quicktime|ogg)|audio\/(?:mpeg|mp4|ogg|wav|webm|aac))$/i
const maxFileBytes = 5 * 1024 * 1024

function fileReference(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192 || !fileBlockReference.test(value)) {
    throw new AppError(400, 'Notion 첨부 파일 주소를 확인해 주세요.')
  }
  return value
}

function fileBytes(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 7_100_000) return
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return
  const data = Buffer.from(value, 'base64')
  if (!data.length || data.length > maxFileBytes) return
  return data
}

function fileContent(result: unknown) {
  const content = object(result).content
  if (!Array.isArray(content)) return
  for (const raw of content) {
    const entry = object(raw)
    const resource = object(entry.resource)
    const mimeType = label(entry.mimeType ?? resource.mimeType).toLowerCase()
    if (!inlineFileMime.test(mimeType)) continue
    const encoded =
      typeof entry.data === 'string'
        ? entry.data
        : typeof resource.blob === 'string'
          ? resource.blob
          : entry.type === 'text' && typeof entry.text === 'string'
            ? entry.text
            : undefined
    const data = fileBytes(encoded)
    if (data) return { mimeType, data }
  }
}

function fileLink(result: unknown, source: string) {
  const response = object(result)
  let data = object(response.structuredContent)
  if (!Array.isArray(data.files)) {
    const text = (Array.isArray(response.content) ? response.content : [])
      .map(object)
      .find((entry) => entry.type === 'text')?.text
    if (typeof text === 'string') {
      try {
        data = object(JSON.parse(text))
      } catch {
        return
      }
    }
  }
  if (!Array.isArray(data.files)) return
  const entry = data.files.map(object).find((file) => file.reference === source)
  const url = URL.parse(label(entry?.url))
  if (
    url &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    /(^|\.)notion\.(com|so)$/.test(url.hostname)
  )
    return url.href
}

function appearance(data: Json) {
  const icon = object(data.icon)
  const cover = object(data.cover)
  const url = label(object(cover.external).url)
  const custom = label(object(icon.custom_emoji).url)
  return {
    ...(icon.type === 'emoji' &&
      typeof icon.emoji === 'string' &&
      emoji.test(icon.emoji) && { icon: icon.emoji }),
    ...(icon.type === 'custom_emoji' &&
      /^https:\/\/s3-us-west-2\.amazonaws\.com\/public\.notion-static\.com\/[\w./-]+(?:\?[\w=&.-]+)?$/.test(
        custom,
      ) && { icon: custom }),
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
  const layout = {
    ...(data.full_width === true && { fullWidth: true }),
    ...(data.small_text === true && { smallText: true }),
  }
  if (typeof data.markdown === 'string') return { markdown: data.markdown, truncated, ...layout }
  const text = data.text
  if (typeof text !== 'string') invalid()

  // The hosted tool wraps the body with the ancestor path and database properties.
  // Leave literal tags in an unwrapped Markdown document alone.
  if (!/<page(?:\s|>)|<properties>|<ancestor-path>|^<content>|^<blank-page\s*\/>/.test(text)) {
    return { markdown: text, truncated, ...layout }
  }
  const properties = text.indexOf('</properties>')
  const start = text.indexOf('<content>', properties)
  const end = text.lastIndexOf('</content>')
  if (start >= 0 && end > start) {
    const markdown = text.slice(start + '<content>'.length, end).replace(/^\r?\n|\r?\n$/g, '')
    return { markdown, truncated, ...layout }
  }
  if (/<blank-page\s*\/>/.test(text)) return { markdown: '', truncated, ...layout }
  if (start >= 0 || text.includes('<properties>') || text.includes('<ancestor-path>')) invalid()
  return { markdown: text, truncated, ...layout }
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

  const databaseInfoById = new Map<string, Promise<DatabaseInfo>>()
  const databaseInfoBySource = new Map<string, DatabaseInfo>()
  function infoForDatabase(databaseId: string) {
    let pending = databaseInfoById.get(databaseId)
    if (!pending) {
      pending = (async (): Promise<DatabaseInfo> => {
        const data = await call(fetch!, { id: databaseId })
        if (object(data.metadata).type !== 'database' && data.object !== 'database') return {}
        const text = typeof data.text === 'string' ? data.text : ''
        const source = text.match(
          /<data-source\b[^>]*\burl=["']collection:\/\/([a-f0-9-]{36})["']/i,
        )?.[1]
        return {
          ...(source && id(source) && { source }),
          ...(label(data.title) && { title: label(data.title).slice(0, 200) }),
          ...(databaseViews(text)[0] && { view: databaseViews(text)[0] }),
        }
      })().catch(() => ({}))
      databaseInfoById.set(databaseId, pending)
    }
    return pending
  }

  // Database blocks in page Markdown do not always carry a data-source URL. The
  // database page itself provides it, along with the active view's title and columns.
  async function enrichDatabases(markdown: string) {
    if (!markdown.includes('<database')) return markdown
    let output = ''
    let cursor = 0
    let resolved = 0
    for (const match of markdown.matchAll(/<database\b([^>]*)>([\s\S]*?)<\/database>/g)) {
      if (resolved >= 16) break
      const attrs = match[1]
      const url = attrs.match(/\burl=["']([^"']+)["']/i)?.[1]
      const databaseId = id(
        url?.match(/([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:[?#]|$)/i)?.[1],
      )
      if (!databaseId) continue
      resolved++
      const info = await infoForDatabase(databaseId)
      if (info.source) databaseInfoBySource.set(info.source, info)
      const nextAttrs =
        info.source && !/\bdata-source-url\s*=/i.test(attrs)
          ? attrs + ` data-source-url="collection://${info.source}"`
          : attrs
      const inner = !match[2].trim() && info.title ? info.title : match[2]
      const start = match.index!
      output += markdown.slice(cursor, start) + `<database${nextAttrs}>${inner}</database>`
      cursor = start + match[0].length
    }
    return output + markdown.slice(cursor)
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
        return databasePages(result, sourceId, databaseInfoBySource.get(sourceId))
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
    return databasePages(result, sourceId, databaseInfoBySource.get(sourceId))
  }

  const fileCache = new Map<string, Promise<NotionFile>>()
  const fileLinkCache = new Map<string, Promise<string | undefined>>()
  function downloadLink(source: string) {
    if (!tools.has('notion-get-file-download-urls')) return Promise.resolve(undefined)
    let pending = fileLinkCache.get(source)
    if (!pending) {
      pending = request(() => session.call('notion-get-file-download-urls', { references: [source] }))
        .then((result) => fileLink(result, source))
        .catch(() => undefined)
      fileLinkCache.set(source, pending)
    }
    return pending
  }
  async function file(value: unknown): Promise<NotionFile> {
    const source = fileReference(value)
    let pending = fileCache.get(source)
    if (!pending) {
      pending = (async (): Promise<NotionFile> => {
        let failure: unknown
        if (tools.has('notion-get-file-content')) {
          try {
            const result = await request(() => session.call('notion-get-file-content', { file: source }))
            const decoded = fileContent(result)
            if (decoded) return { kind: 'data', ...decoded }
          } catch (error) {
            failure = error
          }
        }
        const url = await downloadLink(source)
        if (url) return { kind: 'link', url }
        if (failure instanceof AppError) throw failure
        throw new AppError(404, 'Notion 첨부 파일을 열 수 없습니다. 페이지 권한을 확인해 주세요.')
      })().catch((error) => {
        fileCache.delete(source)
        throw error
      })
      fileCache.set(source, pending)
      if (fileCache.size > 8) fileCache.delete(fileCache.keys().next().value!)
    }
    return pending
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
    file,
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
      const body = pageBody(data)
      return { ...body, markdown: await enrichDatabases(body.markdown), ...appearance(data) }
    },
  }
}
