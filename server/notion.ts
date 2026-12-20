import express, { type Request, type RequestHandler, type ErrorRequestHandler } from 'express'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '../shared/model.ts'
import type { NotionSpace } from '../shared/notion.ts'
import { connectOAuth, connectToken, NotionLimit } from './notionApi.ts'
import { createNotionMcpClient } from './notionMcpClient.ts'
import { readNotionWorkspace } from './notionMcpReader.ts'
import { notionAppearance } from './notionAppearance.ts'

type Connection =
  Awaited<ReturnType<typeof connectToken>> | Awaited<ReturnType<typeof readNotionWorkspace>>
type Authorization = {
  binding: string
  expires: number
  redirect: string
  issuer?: string
  finish: (code: string) => Promise<Connection>
}
const issuer = 'https://mcp.notion.com'

const oauthLifetime = 10 * 60_000
const failure = '/?notionError=1'
const local = ['127.0.0.1', 'localhost', '[::1]']

function origin(req: Request) {
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
  const forwarded = req.get('x-forwarded-proto')
  const host = req.get('host')?.toLowerCase()
  if (!host) return
  if (req.secure || (loopback && process.env.KIVO_SECURE_COOKIE === 'true' && forwarded === 'https')) {
    return 'https://' + host
  }
  if (loopback && !forwarded && local.includes(req.hostname.toLowerCase())) return 'http://' + host
}

function loginConfig(req: Request) {
  const site = origin(req)
  if (!site) return
  const redirect = site + req.baseUrl + '/callback'
  const configured = process.env.KIVO_NOTION_REDIRECT_URI?.trim()
  const clientId = process.env.KIVO_NOTION_CLIENT_ID?.trim()
  const secret = process.env.KIVO_NOTION_CLIENT_SECRET?.trim()
  // Only derive a redirect from a local loopback Host. Network deployments
  // must pin the exact callback URL before we register it with Notion.
  if (configured && configured !== redirect) return
  if (clientId || secret) {
    if (clientId && secret && configured) return { mode: 'rest' as const, redirect, clientId, secret }
    return
  }
  if (!configured && !site.startsWith('http://')) return
  const url = URL.parse(redirect)
  if (!url || url.origin !== site || url.pathname !== '/api/notion/callback' || url.search || url.hash)
    return
  return { mode: 'mcp' as const, redirect }
}

function binding(req: Request, nonce?: string) {
  const cookies = req.headers.cookie ?? ''
  const session = cookies.match(/(?:^|;\s*)kivo=([a-f0-9]{64})(?:;|$)/)?.[1] ?? ''
  nonce ??= cookies.match(/(?:^|;\s*)kivo_notion=([a-f0-9]{64})(?:;|$)/)?.[1]
  if (!nonce) return
  return createHash('sha256')
    .update(nonce + session)
    .digest('hex')
}

// A cross-site redirect omits the Strict KIVO cookie. Serve only a static reload
// before login verification. All state checks and the code exchange stay behind it.
export const notionCallbackLanding: RequestHandler = (req, res, next) => {
  if (req.get('sec-fetch-site') !== 'cross-site' || req.method !== 'GET') return next()
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  if (!binding(req) || !origin(req)) return res.redirect(failure)
  res.type('html').send('<!doctype html><meta http-equiv="refresh" content="0"><title>KIVO</title>')
}

export function notionRouter(configDir?: string): express.Router {
  const client = createNotionMcpClient()
  const router = express.Router()
  const connections = new Map<string, Connection>()
  const pending = new Map<string, Authorization>()
  let active = 0
  let reset = 0
  let attempts = 0

  async function limited<T>(run: () => Promise<T>) {
    if (active >= 8) throw new NotionLimit(1)
    active++
    try {
      return await run()
    } finally {
      active--
    }
  }

  function register(connection: Connection): NotionSpace {
    const previous = [...connections].find(([, entry]) => entry.bot === connection.bot)
    if (!previous && connections.size >= 32) {
      throw new AppError(409, '연결한 Notion 워크스페이스를 정리한 뒤 다시 시도해 주세요.')
    }
    const id = previous?.[0] ?? randomUUID()
    connections.set(id, connection)
    return { id, name: connection.name }
  }

  function get(id: string) {
    const connection = connections.get(id)
    if (!connection) throw new AppError(404, 'Notion 워크스페이스를 다시 연결해 주세요.')
    return connection
  }

  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    if (!origin(req)) {
      if (req.path === '/callback') return res.redirect(failure)
      throw new AppError(403, 'Notion은 이 컴퓨터의 로컬 주소 또는 HTTPS로 이용해 주세요.')
    }
    if (req.method === 'POST' && req.path !== '/disconnect') {
      const now = Date.now()
      if (reset <= now) {
        reset = now + 60_000
        attempts = 0
      }
      if (++attempts > 20) throw new NotionLimit(Math.ceil((reset - now) / 1000))
    }
    next()
  })

  router.get('/spaces', (req, res) => {
    const spaces = Array.from(connections, ([id, value]) => ({
      id,
      name: value.name,
      sections: 'sections' in value ? value.sections : undefined,
      search: 'search' in value ? value.search : undefined,
      database: 'database' in value && value.database ? true : undefined,
    }))
    res.json({ spaces, oauth: Boolean(loginConfig(req)), search: true })
  })
  router.post('/connect', async (req, res) => {
    const connection = await limited(() => connectToken(req.body?.token, req.body?.name))
    res.json(register(connection))
  })
  router.post('/disconnect', (req, res) => {
    const id = req.body?.id
    get(id)
    connections.delete(id)
    res.json({ ok: true })
  })

  router.post('/authorize', async (req, res) => {
    const config = loginConfig(req)
    if (!config) throw new AppError(503, '이 주소에서 Notion 로그인을 사용할 수 없습니다.')
    const now = Date.now()
    for (const [key, entry] of pending) if (entry.expires <= now) pending.delete(key)
    if (pending.size >= 32) throw new NotionLimit(60)
    const state = randomBytes(32).toString('hex')
    const nonce = randomBytes(32).toString('hex')
    const session = {
      binding: binding(req, nonce)!,
      expires: now + oauthLifetime,
      redirect: config.redirect,
    }
    let url: string
    if (config.mode === 'mcp') {
      const flow = await limited(() => client.authorize(config.redirect, state))
      url = flow.url
      pending.set(state, {
        ...session,
        issuer,
        finish: async (code) => readNotionWorkspace(await flow.finish(code)),
      })
    } else {
      const query = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirect,
        owner: 'user',
        response_type: 'code',
        state,
      })
      url = 'https://api.notion.com/v1/oauth/authorize?' + query
      pending.set(state, { ...session, finish: (code) => connectOAuth(config, code) })
    }
    res.cookie('kivo_notion', nonce, {
      path: req.baseUrl + '/callback',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.redirect.startsWith('https:'),
      maxAge: oauthLifetime,
    })
    res.json({ url })
  })

  router.get('/callback', async (req, res) => {
    const config = loginConfig(req)
    const { state, code, error } = req.query
    const entry = typeof state === 'string' && pending.get(state)
    if (
      req.method !== 'GET' ||
      !config ||
      !entry ||
      entry.redirect !== config.redirect ||
      entry.expires <= Date.now() ||
      entry.binding !== binding(req)
    ) {
      return res.redirect(failure)
    }
    pending.delete(state)
    res.clearCookie('kivo_notion', { path: req.baseUrl + '/callback' })
    if (
      (entry.issuer && req.query.iss !== entry.issuer) ||
      error !== undefined ||
      typeof code !== 'string' ||
      !code ||
      code.length > 4096
    ) {
      return res.redirect(failure)
    }
    try {
      const space = register(await limited(() => entry.finish(code)))
      res.redirect('/?notion=' + space.id)
    } catch {
      res.redirect(failure)
    }
  })

  router.get('/:id/pages', async (req, res) => {
    const connection = get(req.params.id)
    const { query, source, cursor } = req.query
    if (query !== undefined && (typeof query !== 'string' || query.length > 200))
      throw new AppError(400, '검색어를 확인하세요.')
    if (
      source !== undefined &&
      (typeof source !== 'string' ||
        !('sections' in connection) ||
        !connection.sections.includes(source))
    )
      throw new AppError(400, '페이지 목록을 확인하세요.')
    if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 8192))
      throw new AppError(400, '페이지 목록 위치를 확인하세요.')
    const result = await limited(() => connection.pages(cursor, query?.trim(), source))
    let homeId: string | undefined
    // Resolve ambiguous workspace titles without fetching unrelated page bodies.
    if (configDir && query?.trim() === connection.name.trim()) {
      const name = query.trim().normalize().toLowerCase()
      const matches = result.pages.filter((page) => page.title.normalize().toLowerCase() === name)
      if (matches.length > 1) {
        for (const match of matches) {
          if (await notionAppearance(configDir, match.id)) {
            homeId = match.id
            break
          }
        }
      }
    }
    if (connection !== get(req.params.id)) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
    res.json(homeId ? { ...result, homeId } : result)
  })
  router.get('/:id/pages/:pageId', async (req, res) => {
    const connection = get(req.params.id)
    const result = await limited(() => connection.markdown(req.params.pageId))
    const appearance = await notionAppearance(configDir, req.params.pageId)
    if (connection !== get(req.params.id)) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
    res.json(appearance ? { ...result, appearance } : result)
  })
  router.get('/:id/database/:sourceId', async (req, res) => {
    const connection = get(req.params.id)
    const database = 'database' in connection && connection.database
    if (!database) throw new AppError(403, '이 연결에서는 Notion 데이터베이스를 조회할 수 없습니다.')
    if (Object.keys(req.query).length) throw new AppError(400, '데이터베이스 조회 요청을 확인하세요.')
    const result = await limited(() => database(req.params.sourceId))
    if (connection !== get(req.params.id)) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
    res.json(result)
  })

  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof NotionLimit) res.set('Retry-After', String(err.seconds))
    next(err)
  }
  router.use(errors)
  return router
}
