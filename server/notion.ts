import express, { type Request, type RequestHandler, type ErrorRequestHandler } from 'express'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '../shared/model.ts'
import type { NotionSpace } from '../shared/notion.ts'
import { connectOAuth, connectToken, NotionLimit } from './notionApi.ts'

type Connection = Awaited<ReturnType<typeof connectToken>>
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

function oauth(req: Request) {
  const clientId = process.env.KIVO_NOTION_CLIENT_ID?.trim()
  const secret = process.env.KIVO_NOTION_CLIENT_SECRET?.trim()
  const redirect = process.env.KIVO_NOTION_REDIRECT_URI?.trim()
  if (!clientId || !secret || !redirect || redirect !== origin(req) + req.baseUrl + '/callback') return
  return { clientId, secret, redirect }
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

export function notionRouter(): express.Router {
  const router = express.Router()
  const connections = new Map<string, Connection>()
  const pending = new Map<string, { binding: string; expires: number }>()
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
    const spaces = Array.from(connections, ([id, { name }]) => ({ id, name }))
    res.json({ spaces, oauth: Boolean(oauth(req)) })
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

  router.post('/authorize', (req, res) => {
    const config = oauth(req)
    if (!config) throw new AppError(503, '이 주소에서 Notion 로그인을 사용할 수 없습니다.')
    const now = Date.now()
    for (const [key, entry] of pending) if (entry.expires <= now) pending.delete(key)
    if (pending.size >= 32) throw new NotionLimit(60)
    const state = randomBytes(32).toString('hex')
    const nonce = randomBytes(32).toString('hex')
    pending.set(state, { binding: binding(req, nonce)!, expires: now + oauthLifetime })
    res.cookie('kivo_notion', nonce, {
      path: req.baseUrl + '/callback',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.redirect.startsWith('https:'),
      maxAge: oauthLifetime,
    })
    const query = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirect,
      owner: 'user',
      response_type: 'code',
      state,
    })
    res.json({ url: 'https://api.notion.com/v1/oauth/authorize?' + query })
  })

  router.get('/callback', async (req, res) => {
    const config = oauth(req)
    const { state, code, error } = req.query
    const entry = typeof state === 'string' && pending.get(state)
    if (
      req.method !== 'GET' ||
      !config ||
      !entry ||
      entry.expires <= Date.now() ||
      entry.binding !== binding(req)
    ) {
      return res.redirect(failure)
    }
    pending.delete(state)
    res.clearCookie('kivo_notion', { path: req.baseUrl + '/callback' })
    if (error !== undefined || typeof code !== 'string' || !code || code.length > 4096) {
      return res.redirect(failure)
    }
    try {
      const space = register(await limited(() => connectOAuth(config, code)))
      res.redirect('/?notion=' + space.id)
    } catch {
      res.redirect(failure)
    }
  })

  router.get('/:id/pages', async (req, res) => {
    const connection = get(req.params.id)
    const result = await limited(() => connection.pages(req.query.cursor))
    if (connection !== get(req.params.id)) throw new AppError(409, 'Notion 연결이 변경되었습니다.')
    res.json(result)
  })
  router.get('/:id/pages/:pageId', async (req, res) => {
    const connection = get(req.params.id)
    const result = await limited(() => connection.markdown(req.params.pageId))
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
