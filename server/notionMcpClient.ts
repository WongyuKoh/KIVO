import { createHash, randomBytes } from 'node:crypto'
import { AppError } from '../shared/model.ts'
import { NotionLimit, NotionUnauthorized as Unauthorized } from './notionApi.ts'

const issuer = 'https://mcp.notion.com'
const resource = issuer + '/mcp'
const authorizeUrl = issuer + '/authorize'
const registerUrl = issuer + '/register'
const tokenUrl = issuer + '/token'
const protocolVersion = '2026-07-28'
const maxOAuthBytes = 64 * 1024
const maxMcpBytes = 8 * 1024 * 1024
export const queryTool = 'notion-query-data-sources'
const readTools = new Set([
  'notion-get-self',
  'notion-list-pages',
  queryTool,
  'notion-search',
  'notion-ai-search', // Workspace-owned connections may advertise the earlier search tool.
  'notion-fetch',
  'fetch',
  'search',
  'notion-get-file-content',
  'notion-get-file-download-urls',
])

type Json = Record<string, unknown>
export type SavedMcp = {
  clientId: string
  access: string
  refresh?: string
  refreshAt: number | null
  workspaceId?: string
  workspaceName?: string
  botId?: string
}
type OnCredentials = (value: SavedMcp) => Promise<void>

export type McpSession = {
  workspaceId?: string
  workspaceName?: string
  botId?: string
  tools: () => Promise<string[]>
  supportsDataSource: (name: string) => boolean
  call: (name: string, args: Json) => Promise<unknown>
}

function isObject(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function opaque(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,8192}$/.test(value)
}

function invalid(): never {
  throw new AppError(502, 'Notion 응답을 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.')
}

// The plan's row allowance is separate from the rate limit on all MCP requests.
export class NotionQueryLimit extends NotionLimit {}

export function checkToolLimit(data: unknown) {
  if (!isObject(data) || !isObject(data.error)) return
  const { code, retry_after_seconds: wait } = data.error
  const seconds = typeof wait === 'number' && Number.isSafeInteger(wait) && wait > 0 ? wait : 1
  if (code === 'usage_limit_reached') throw new NotionQueryLimit(seconds)
  if (code === 'rate_limited') throw new NotionLimit(seconds)
}

function parse(text: string): Json {
  const value: unknown = JSON.parse(text)
  if (!isObject(value)) invalid()
  return value
}

async function readJson(response: Response, limit: number) {
  let text = ''
  for await (const chunk of chunks(response, limit)) text += chunk
  return parse(text)
}

function result(message: Json, id: number): Json {
  if (
    message.jsonrpc !== '2.0' ||
    message.id !== id ||
    'error' in message ||
    !isObject(message.result)
  ) {
    invalid()
  }
  const value = message.result
  if (value.isError) {
    checkToolLimit(value.structuredContent)
    invalid()
  }
  if ('resultType' in value && value.resultType !== 'complete') invalid()
  return value
}

async function* chunks(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) invalid()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      limit -= value.byteLength
      if (limit < 0) throw new AppError(502, 'Notion 응답이 너무 큽니다.')
      const text = decoder.decode(value, { stream: true })
      if (text) yield text
    }
    decoder.decode()
  } finally {
    void reader.cancel().catch(() => {})
  }
}

// SSE notifications can precede the final reply. Stop reading as soon as it arrives.
async function readEvents(stream: AsyncIterable<string>, id: number) {
  let partial = ''
  let cr = false
  let data: string[] = []
  for await (let chunk of stream) {
    if (cr && chunk.startsWith('\n')) chunk = chunk.slice(1)
    cr = chunk.endsWith('\r')
    const lines = chunk.split(/\r\n?|\n/)
    lines[0] = partial + lines[0]
    partial = lines.pop()!
    for (const line of lines) {
      if (line === 'data' || line.startsWith('data:')) {
        data.push(line.slice(line[5] === ' ' ? 6 : 5))
      } else if (!line && data.length) {
        const text = data.join('\n')
        data = []
        if (!text) continue
        const message = parse(text)
        if (message.jsonrpc === '2.0' && !('id' in message) && typeof message.method === 'string')
          continue
        return result(message, id)
      }
    }
  }
  invalid()
}

async function request(url: string, init: RequestInit = {}, id?: number): Promise<Json> {
  const signal = AbortSignal.timeout(15_000)
  try {
    const response = await fetch(url, {
      ...init,
      headers: {
        Accept: id === undefined ? 'application/json' : 'application/json, text/event-stream',
        ...init.headers,
      },
      redirect: 'error',
      signal,
    })
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.ok && type === 'text/event-stream' && id !== undefined) {
      return await readEvents(chunks(response, maxMcpBytes), id)
    }
    if (url === tokenUrl && response.status === 400 && type === 'application/json') {
      const { error } = await readJson(response, maxOAuthBytes)
      if (error === 'invalid_grant' || error === 'invalid_client') throw new Unauthorized()
      invalid()
    }
    if (!response.ok || type !== 'application/json') {
      void response.body?.cancel().catch(() => {})
      if (response.status === 401) throw new Unauthorized()
      if (response.status === 403) throw new AppError(403, 'Notion의 읽기 권한을 확인해 주세요.')
      if (response.status === 429)
        throw new AppError(429, 'Notion 요청이 많습니다. 잠시 후 다시 시도해 주세요.')
      invalid()
    }
    const message = await readJson(response, id === undefined ? maxOAuthBytes : maxMcpBytes)
    return id === undefined ? message : result(message, id)
  } catch (error) {
    if (error instanceof AppError) throw error
    if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
      throw new AppError(504, 'Notion 응답 시간이 초과되었습니다.')
    }
    invalid()
  }
}

async function register(redirect: string) {
  // Discovery verifies the pinned URLs. No metadata or redirect can choose a fetch target.
  const info = await request(issuer + '/.well-known/oauth-protected-resource/mcp')
  if (
    info.resource !== resource ||
    !Array.isArray(info.authorization_servers) ||
    !info.authorization_servers.includes(issuer)
  )
    invalid()
  const metadata = await request(issuer + '/.well-known/oauth-authorization-server')
  if (
    metadata.issuer !== issuer ||
    metadata.authorization_endpoint !== authorizeUrl ||
    metadata.registration_endpoint !== registerUrl ||
    metadata.token_endpoint !== tokenUrl ||
    (metadata.protected_resources !== undefined &&
      (!Array.isArray(metadata.protected_resources) ||
        !metadata.protected_resources.includes(resource))) ||
    !Array.isArray(metadata.code_challenge_methods_supported) ||
    !metadata.code_challenge_methods_supported.includes('S256') ||
    !Array.isArray(metadata.token_endpoint_auth_methods_supported) ||
    !metadata.token_endpoint_auth_methods_supported.includes('none')
  )
    invalid()

  const client = await request(registerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'KIVO',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  })
  if (
    !opaque(client.client_id) ||
    (client.token_endpoint_auth_method !== undefined && client.token_endpoint_auth_method !== 'none') ||
    (client.redirect_uris !== undefined &&
      (!Array.isArray(client.redirect_uris) || !client.redirect_uris.includes(redirect)))
  )
    invalid()
  return client.client_id
}

async function exchange(clientId: string, grant: Record<string, string>): Promise<SavedMcp> {
  const data = await request(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, resource, ...grant }).toString(),
  })
  const { access_token, token_type, refresh_token, expires_in, workspace_id, workspace_name, bot_id } =
    data
  if (
    !opaque(access_token) ||
    (token_type !== undefined &&
      (typeof token_type !== 'string' || token_type.toLowerCase() !== 'bearer')) ||
    (refresh_token !== undefined && !opaque(refresh_token)) ||
    (expires_in !== undefined &&
      (typeof expires_in !== 'number' || !Number.isSafeInteger(expires_in) || expires_in < 0))
  )
    invalid()
  const lifetime = expires_in === undefined ? null : expires_in * 1000
  const refreshAt = lifetime === null ? null : Date.now() + lifetime - Math.min(300_000, lifetime / 10)
  if (refreshAt !== null && !Number.isSafeInteger(refreshAt)) invalid()
  return {
    clientId,
    access: access_token,
    refresh: refresh_token,
    refreshAt,
    workspaceId: opaque(workspace_id) ? workspace_id : undefined,
    workspaceName: typeof workspace_name === 'string' ? workspace_name.trim() || undefined : undefined,
    botId: opaque(bot_id) ? bot_id : undefined,
  }
}

async function saveCredentials(value: SavedMcp, onCredentials?: OnCredentials) {
  try {
    await onCredentials?.({ ...value })
  } catch {
    throw new AppError(500, 'Notion 로그인 정보를 저장할 수 없습니다. 잠시 후 다시 시도해 주세요.')
  }
}

export function restoreMcpSession(saved: unknown, onCredentials: OnCredentials): McpSession {
  if (!isObject(saved)) throw new Unauthorized()
  const { clientId, access, refresh, refreshAt, workspaceId, workspaceName, botId } = saved
  if (
    !opaque(clientId) ||
    !opaque(access) ||
    (refresh !== undefined && !opaque(refresh)) ||
    (refreshAt !== null &&
      (typeof refreshAt !== 'number' || !Number.isSafeInteger(refreshAt) || refreshAt < 0)) ||
    (workspaceId !== undefined && !opaque(workspaceId)) ||
    (workspaceName !== undefined &&
      (typeof workspaceName !== 'string' ||
        !workspaceName.trim() ||
        workspaceName.length > maxOAuthBytes)) ||
    (botId !== undefined && !opaque(botId))
  )
    throw new Unauthorized()
  return session(
    { clientId, access, refresh, refreshAt, workspaceId, workspaceName, botId },
    onCredentials,
  )
}

export function createNotionMcpClient() {
  const registrations = new Map<string, Promise<string>>()
  return {
    async authorize(redirect: string, state: string) {
      let registration = registrations.get(redirect)
      if (!registration) {
        registration = register(redirect).catch((error) => {
          registrations.delete(redirect)
          throw error
        })
        registrations.set(redirect, registration)
      }
      const clientId = await registration
      const verifier = randomBytes(32).toString('base64url')
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirect,
        resource,
        state,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        prompt: 'consent',
      })
      return {
        url: authorizeUrl + '?' + query,
        async finish(code: string, onCredentials?: OnCredentials): Promise<McpSession> {
          const saved = await exchange(clientId, {
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
          })
          await saveCredentials(saved, onCredentials)
          return session(saved, onCredentials)
        },
      }
    },
  }
}

const meta = {
  'io.modelcontextprotocol/protocolVersion': protocolVersion,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'kivo', version: '0.1.0' },
}

function transport(current: SavedMcp | undefined, onCredentials?: OnCredentials) {
  let refreshing: Promise<SavedMcp> | undefined
  let unsaved: SavedMcp | undefined
  let sequence = 0

  async function rotate(previous: SavedMcp) {
    if (!previous.refresh) throw new Unauthorized()
    // A failed write must not cause another exchange with a spent refresh token.
    if (!unsaved) {
      const next = await exchange(previous.clientId, {
        grant_type: 'refresh_token',
        refresh_token: previous.refresh,
      })
      if (
        (next.workspaceId && previous.workspaceId && next.workspaceId !== previous.workspaceId) ||
        (next.botId && previous.botId && next.botId !== previous.botId)
      )
        throw new Unauthorized()
      unsaved = {
        ...previous,
        access: next.access,
        refresh: next.refresh ?? previous.refresh,
        refreshAt: next.refreshAt,
      }
    }
    await saveCredentials(unsaved, onCredentials)
    current = unsaved
    unsaved = undefined
    return current
  }

  // Late 401s use the already rotated token. Concurrent ones share one exchange.
  async function refresh(previous: SavedMcp) {
    if (!current) throw new Unauthorized()
    if (current !== previous) return current
    refreshing ??= rotate(previous)
      .catch((error) => {
        if (error instanceof Unauthorized) current = undefined
        throw error
      })
      .finally(() => {
        refreshing = undefined
      })
    return refreshing
  }

  return async (
    method: 'tools/list' | 'tools/call',
    params: Json,
    headers: Record<string, string> = {},
  ) => {
    if (!current) throw new Unauthorized()
    const original = current
    const id = ++sequence
    let body: string
    try {
      body = JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } })
    } catch {
      throw new AppError(400, 'Notion 도구의 입력값을 확인해 주세요.')
    }
    function send(credentials: SavedMcp) {
      return request(
        resource,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + credentials.access,
            'Content-Type': 'application/json',
            'MCP-Protocol-Version': protocolVersion,
            'Mcp-Method': method,
            ...headers,
          },
          body,
        },
        id,
      )
    }
    if (
      refreshing ||
      unsaved ||
      (original.refresh && original.refreshAt !== null && Date.now() >= original.refreshAt)
    ) {
      return send(await refresh(original))
    }
    try {
      return await send(original)
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error
      return send(await refresh(original))
    }
  }
}

type Parameter = { path: string[]; header: string; type: string }

// Only primitive properties on a static path may be mirrored into Mcp-Param-*.
function parameters(schema: unknown) {
  const found: Parameter[] = []
  const names = new Set<string>()
  function visit(value: unknown, path: string[] | undefined, depth: number): boolean {
    if (!value || typeof value !== 'object') return true
    if (depth > 32) return false
    for (const [key, child] of Object.entries(value)) {
      if (key === 'x-mcp-header') {
        if (
          !path?.length ||
          !isObject(value) ||
          typeof value.type !== 'string' ||
          !['string', 'integer', 'boolean'].includes(value.type) ||
          typeof child !== 'string' ||
          !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(child) ||
          names.has(child.toLowerCase())
        )
          return false
        names.add(child.toLowerCase())
        found.push({ path, header: 'Mcp-Param-' + child, type: value.type })
      } else if (path && key === 'properties' && isObject(child)) {
        for (const [name, property] of Object.entries(child)) {
          if (!visit(property, [...path, name], depth + 1)) return false
        }
      } else if (!visit(child, undefined, depth + 1)) return false
    }
    return true
  }
  return visit(schema, [], 0) ? found : undefined
}

function toolHeaders(name: string, args: Json, fields: Parameter[]) {
  const headers: Record<string, string> = { 'Mcp-Name': name }
  for (const { path, header, type } of fields) {
    let value: unknown = args
    for (const key of path) value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined
    if (value == null) continue
    if (type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== type) {
      throw new AppError(400, 'Notion 도구의 입력값을 확인해 주세요.')
    }
    const text = String(value)
    headers[header] =
      text.trim() !== text || /[^\t\x20-\x7e]/.test(text) || /^=\?base64\?.*\?=$/.test(text)
        ? '=?base64?' + Buffer.from(text).toString('base64') + '?='
        : text
  }
  return headers
}

function acceptsSource(schema: unknown): boolean {
  if (!isObject(schema)) return false
  if (isObject(schema.properties) && Object.hasOwn(schema.properties, 'data_source_url')) return true
  return [schema.anyOf, schema.oneOf].some((cases) => Array.isArray(cases) && cases.some(acceptsSource))
}

function session(saved: SavedMcp, onCredentials?: OnCredentials): McpSession {
  const rpc = transport(saved, onCredentials)
  let catalog: { fields: Map<string, Parameter[]>; scoped: Set<string>; expires: number } | undefined

  async function tools() {
    const listed = new Map<string, Parameter[]>()
    const scoped = new Set<string>()
    const cursors = new Set<string>()
    let cursor: string | undefined
    let expires = Infinity
    do {
      const page = await rpc('tools/list', { cursor })
      if (!Array.isArray(page.tools)) invalid()
      const ttl = typeof page.ttlMs === 'number' && Number.isSafeInteger(page.ttlMs) ? page.ttlMs : 0
      expires = Math.min(expires, Date.now() + ttl)
      for (const tool of page.tools) {
        if (!isObject(tool) || typeof tool.name !== 'string' || !readTools.has(tool.name)) continue
        const fields = parameters(tool.inputSchema)
        if (!fields) continue
        listed.set(tool.name, fields)
        const schema = tool.inputSchema
        if (tool.name === queryTool) {
          if (isObject(schema) && isObject(schema.properties) && acceptsSource(schema.properties.data))
            scoped.add(tool.name)
        } else if (acceptsSource(schema)) scoped.add(tool.name)
      }
      if (page.nextCursor == null) break
      if (!opaque(page.nextCursor) || cursors.has(page.nextCursor) || cursors.size >= 15) invalid()
      cursor = page.nextCursor
      cursors.add(cursor)
    } while (cursor)
    catalog = { fields: listed, scoped, expires }
    return [...listed.keys()]
  }

  return {
    workspaceId: saved.workspaceId,
    workspaceName: saved.workspaceName,
    botId: saved.botId,
    tools,
    supportsDataSource: (name: string) => catalog?.scoped.has(name) ?? false,
    async call(name: string, args: Json) {
      if (!readTools.has(name)) throw new AppError(403, '허용되지 않은 Notion 도구입니다.')
      if (!catalog || Date.now() >= catalog.expires) await tools()
      const fields = catalog?.fields.get(name)
      if (!fields) throw new AppError(403, '이 연결에서 사용할 수 없는 Notion 도구입니다.')
      // A refreshed tool schema must still accept the source constraint before we send a search.
      const rows = name === queryTool
      if (rows || 'data_source_url' in args) {
        if (!catalog?.scoped.has(name)) throw new AppError(403, '데이터 소스 범위를 지정할 수 없습니다.')
        const input = rows ? args.data : args
        if (
          !isObject(input) ||
          (rows && (input.mode !== 'rows' || 'data_source_urls' in input || 'query' in input)) ||
          typeof input.data_source_url !== 'string' ||
          !/^collection:\/\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.data_source_url)
        )
          throw new AppError(400, '데이터베이스 조회 요청을 확인하세요.')
      }
      return rpc('tools/call', { name, arguments: args }, toolHeaders(name, args, fields))
    },
  }
}
