import express, { type Request, type RequestHandler, type ErrorRequestHandler } from 'express'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { AppError } from '../shared/model.ts'
import { createNotionConnections, type Login } from './notionConnections.ts'
import { connectOAuth, connectToken, NotionLimit } from './notionApi.ts'
import { createNotionMcpClient } from './notionMcpClient.ts'
import { readNotionWorkspace } from './notionMcpReader.ts'
import { notionAppearance } from './notionAppearance.ts'

type Authorization = {
  binding: string
  expires: number
  redirect: string
  issuer?: string
  finish: (code: string) => Login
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

export function notionRouter(configDir?: string, scope = 'default'): express.Router {
  const client = createNotionMcpClient()
  const router = express.Router()
  const connections = createNotionConnections(configDir && join(configDir, 'notion-' + scope))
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

  router.use(async (req, res, next) => {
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
    await connections.ready()
    next()
  })

  router.get('/spaces', (req, res) => {
    res.json({ spaces: connections.list(), oauth: Boolean(loginConfig(req)), search: true })
  })
  router.post('/connect', async (req, res) => {
    const { token, name } = req.body ?? {}
    const space = await limited(() =>
      connections.register((save) =>
        connectToken(token, name, (value) => save({ kind: 'rest', value })),
      ),
    )
    res.json(space)
  })
  router.post('/disconnect', async (req, res) => {
    await connections.disconnect(req.body?.id)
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
        finish: (code) => async (save) =>
          readNotionWorkspace(await flow.finish(code, (value) => save({ kind: 'mcp', value }))),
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
      pending.set(state, {
        ...session,
        finish: (code) => (save) => connectOAuth(config, code, (value) => save({ kind: 'rest', value })),
      })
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
      const space = await limited(() => connections.register(entry.finish(code)))
      res.redirect('/?notion=' + space.id)
    } catch {
      res.redirect(failure)
    }
  })

  router.get('/:id/file', async (req, res) => {
    const { source } = req.query
    if (typeof source !== 'string' || !source || source.length > 8192)
      throw new AppError(400, 'Notion 첨부 파일 주소를 확인해 주세요.')
    const file = await limited(() =>
      connections.read(req.params.id, async (connection) => {
        if (!('file' in connection))
          throw new AppError(403, '이 연결에서는 첨부 파일을 직접 열 수 없습니다.')
        return connection.file(source)
      }),
    )
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    if (file.kind === 'link') return res.redirect(302, file.url)
    const data = file.data
    res.set({
      'Content-Type': file.mimeType,
      'Accept-Ranges': 'bytes',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    })
    const header = req.headers.range
    if (!header) {
      res.set('Content-Length', String(data.length))
      return res.end(data)
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(header)
    if (!match || (!match[1] && !match[2])) {
      res.status(416).set('Content-Range', `bytes */${data.length}`)
      return res.end()
    }
    let start: number
    let end: number
    if (!match[1]) {
      const suffix = Number(match[2])
      if (!Number.isSafeInteger(suffix) || suffix <= 0) {
        res.status(416).set('Content-Range', `bytes */${data.length}`)
        return res.end()
      }
      start = Math.max(0, data.length - suffix)
      end = data.length - 1
    } else {
      start = Number(match[1])
      end = match[2] ? Number(match[2]) : data.length - 1
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start > end ||
        start >= data.length
      ) {
        res.status(416).set('Content-Range', `bytes */${data.length}`)
        return res.end()
      }
      end = Math.min(end, data.length - 1)
    }
    res.status(206).set({
      'Content-Range': `bytes ${start}-${end}/${data.length}`,
      'Content-Length': String(end - start + 1),
    })
    res.end(data.subarray(start, end + 1))
  })
  router.get('/:id/pages', async (req, res) => {
    const { query, source, cursor } = req.query
    if (query !== undefined && (typeof query !== 'string' || query.length > 200))
      throw new AppError(400, '검색어를 확인하세요.')
    if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 8192))
      throw new AppError(400, '페이지 목록 위치를 확인하세요.')
    const data = await limited(() =>
      connections.read(req.params.id, async (connection) => {
        if (
          source !== undefined &&
          (typeof source !== 'string' ||
            !('sections' in connection) ||
            !connection.sections.includes(source))
        )
          throw new AppError(400, '페이지 목록을 확인하세요.')
        const result = await connection.pages(cursor, query?.trim(), source)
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
        return homeId ? { ...result, homeId } : result
      }),
    )
    res.json(data)
  })
  router.get('/:id/pages/:pageId', async (req, res) => {
    const { id, pageId } = req.params
    const data = await limited(() =>
      connections.read(id, async (connection) => {
        const result = await connection.markdown(pageId)
        const appearance = await notionAppearance(configDir, pageId)
        return appearance ? { ...result, appearance } : result
      }),
    )
    res.json(data)
  })
  router.get('/:id/database/:sourceId', async (req, res) => {
    if (Object.keys(req.query).length) throw new AppError(400, '데이터베이스 조회 요청을 확인하세요.')
    const data = await limited(() =>
      connections.read(req.params.id, async (connection) => {
        const database = 'database' in connection && connection.database
        if (!database) throw new AppError(403, '이 연결에서는 Notion 데이터베이스를 조회할 수 없습니다.')
        return database(req.params.sourceId)
      }),
    )
    res.json(data)
  })

  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof NotionLimit) res.set('Retry-After', String(err.seconds))
    next(err)
  }
  router.use(errors)
  return router
}
