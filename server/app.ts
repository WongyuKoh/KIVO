import express, { type Request, type ErrorRequestHandler, type RequestHandler } from 'express'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { AppError, asDraft, type Draft } from '../shared/model.ts'
import { checkDirectory, type Vault } from './vault.ts'
import { aiInfo, ask } from './ai.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Mounts } from './mounts.ts'
import { Spaces } from './spaces.ts'
import { mountRouter } from './mountRouter.ts'
import { notionCallbackLanding, notionRouter } from './notion.ts'
import { sendMedia, uploadMedia } from './media.ts'

export function isLocal(host: string) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host.toLowerCase())
}

export function checkBinding(host: string, password: string) {
  if (!isLocal(host) && password.length < 12) {
    throw new Error('외부 접속에는 KIVO_PASSWORD를 12자 이상으로 설정해 주세요.')
  }
}

function draft(value: unknown): Draft {
  if (!value || typeof value !== 'object') throw new AppError(400, '문서가 필요합니다.')
  const d = value as Draft
  if (
    [d.title, d.folder, d.body, d.cover].some((v) => typeof v !== 'string') ||
    typeof d.favorite !== 'boolean' ||
    !Array.isArray(d.tags) ||
    d.tags.length > 100 ||
    d.tags.some((t) => typeof t !== 'string' || t.length > 100)
  ) {
    throw new AppError(400, '문서 속성을 확인해 주세요.')
  }
  return asDraft(d)
}

export function createApp(
  initial: Vault,
  password: string,
  secure = false,
  name = '내 문서함',
  picker?: () => Promise<{ vault: Vault; name: string }>,
  configDir = join(homedir(), '.kivo'),
  linked = Boolean(picker),
  staticDir = 'dist',
) {
  const spaces = new Spaces(initial, name, picker, configDir, linked)
  const mounts = new Mounts(join(configDir, 'mounts'), linked)
  function selected(req: Request) {
    const id = req.query.space ?? 'default'
    if (typeof id !== 'string' || !id) throw new AppError(400, '워크스페이스를 확인해 주세요.')
    return spaces.get(id)
  }
  async function documents(req: Request) {
    const { vault } = await selected(req)
    await checkDirectory(vault.root)
    return mounts.open(vault)
  }
  const app = express()
  app.disable('x-powered-by')
  const sessions = new Map<string, number>()
  const attempts = new Map<string, { count: number; until: number }>()
  const lifetime = 7 * 24 * 3600 * 1000
  const cookie = { sameSite: 'strict', httpOnly: true, secure, path: '/' } as const
  const sessionKey = (header = '') => header.match(/(?:^|;\s*)kivo=([a-f0-9]{64})(?:;|$)/)?.[1] ?? ''
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; font-src 'self' data:; img-src 'self' data: https:; media-src 'self' https:; frame-src https://www.youtube-nocookie.com; style-src 'self' 'unsafe-inline'",
    })
    if (!password && !isLocal(req.hostname)) return next(new AppError(403, '로컬 주소로 접속해 주세요.'))
    next()
  })
  const api = express.Router()
  app.use('/api', api)
  const requireLogin: RequestHandler = (req, _res, next) => {
    if (password && (sessions.get(sessionKey(req.headers.cookie)) ?? 0) <= Date.now()) {
      return next(new AppError(401, '문서함에 로그인해 주세요.'))
    }
    next()
  }
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.get('origin')
      if (origin && origin !== 'http://' + req.get('host') && origin !== 'https://' + req.get('host')) {
        return next(new AppError(403, '같은 사이트에서 다시 요청해 주세요.'))
      }
    }
    next()
  })
  api.post('/media', requireLogin, async (req, res) => {
    if (!req.is('application/octet-stream') || req.get('X-Kivo-Upload') !== '1') {
      throw new AppError(403, '파일 업로드 요청을 확인해 주세요.')
    }
    const folder = req.query.folder ?? ''
    if (typeof folder !== 'string') throw new AppError(400, '폴더를 확인해 주세요.')
    const storage = await documents(req)
    const file = (folder ? folder + '/' : '') + 'upload'
    const target = storage.media(file)
    const path = await uploadMedia(target.vault.root, req)
    const prefix = file.normalize().slice(0, -target.path.length)
    res
      .status(201)
      .json({ path: prefix + path, relative: '../'.repeat(target.path.split('/').length - 1) + path })
  })
  api.use((req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !req.is('application/json')) {
      return next(new AppError(403, '같은 사이트에서 다시 요청해 주세요.'))
    }
    next()
  })
  api.use(express.json({ limit: '2mb' }))
  api.post('/login', (req, res) => {
    const ip = req.socket.remoteAddress ?? ''
    const now = Date.now()
    for (const [key, exp] of sessions) if (exp <= now) sessions.delete(key)
    for (const [key, attempt] of attempts) if (attempt.until <= now) attempts.delete(key)
    const attempt = attempts.get(ip) ?? { count: 0, until: now + 60_000 }
    if (attempt.count >= 8) throw new AppError(429, '잠시 후 다시 시도해 주세요.')
    const input = Buffer.from(typeof req.body?.password === 'string' ? req.body.password : '')
    const secret = Buffer.from(password)
    if (!password || input.length !== secret.length || !timingSafeEqual(input, secret)) {
      attempt.count++
      attempts.set(ip, attempt)
      throw new AppError(401, '비밀번호가 일치하지 않습니다.')
    }
    attempts.delete(ip)
    const token = randomBytes(32).toString('hex')
    sessions.set(token, now + lifetime)
    res.cookie('kivo', token, { ...cookie, maxAge: lifetime }).json({ ok: true })
  })
  api.post('/logout', (req, res) => {
    sessions.delete(sessionKey(req.headers.cookie))
    res.clearCookie('kivo', cookie).json({ ok: true })
  })
  if (password) api.get('/notion/callback', notionCallbackLanding)
  api.use(requireLogin)
  // Never reopen a password-protected server's connections in an unprotected instance.
  const notionScope = createHash('sha256')
    .update(JSON.stringify([initial.root, Boolean(password), process.env.PORT || '4317']))
    .digest('hex')
  api.use('/notion', notionRouter(configDir, notionScope))
  api.get('/spaces', async (_req, res) => {
    res.json({ spaces: await spaces.list(), canPick: Boolean(picker) })
  })
  api.post('/spaces', async (req, res) => {
    res.status(201).json(await spaces.create(req.body?.name))
  })
  api.post('/folder', async (_req, res) => {
    res.status(201).json(await spaces.pick())
  })
  api.use('/mounts', mountRouter(mounts, selected, picker))
  api.get('/media', async (req, res) => {
    if (typeof req.query.path !== 'string') throw new AppError(400, '파일 경로를 확인해 주세요.')
    const target = (await documents(req)).media(req.query.path)
    return sendMedia(target.vault.root, req, res, target.path)
  })
  api.get('/workspace', async (req, res) => {
    const { vault: base, name: folder } = await selected(req)
    const vault = await mounts.open(base)
    const [notes, ai] = await Promise.all([vault.list(), aiInfo()])
    const stamp = createHash('sha256').update(
      JSON.stringify([folder, ai, Boolean(password), Boolean(picker), vault.folders]),
    )
    for (const n of notes) stamp.update(n.id).update(n.version)
    const version = stamp.digest('hex')
    if (req.query.since === version) return void res.json(null)
    res.json({
      version,
      notes,
      mounts: vault.folders,
      ai,
      protected: Boolean(password),
      folder,
      canPick: Boolean(picker),
    })
  })
  api.post('/notes', async (req, res) => {
    const vault = await documents(req)
    res.status(201).json(await vault.create(draft(req.body)))
  })
  api.put('/notes/:id', async (req, res) => {
    const { version, trashed } = req.body ?? {}
    if (typeof version !== 'string' || !version || typeof trashed !== 'boolean') {
      throw new AppError(400, '문서 버전을 확인해 주세요.')
    }
    const vault = await documents(req)
    res.json(await vault.update(req.params.id, version, draft(req.body), trashed))
  })
  api.get('/notes/:id/raw', async (req, res) => {
    const vault = await documents(req)
    res.type('text/markdown').send(await vault.raw(req.params.id))
  })
  api.post('/ask', async (req, res) => {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    try {
      const vault = await documents(req)
      const result = await ask(req.body, await vault.list(), controller.signal)
      if (!res.destroyed) res.json(result)
    } finally {
      res.off('close', cancel)
    }
  })
  api.use((_req, _res, next) => next(new AppError(404, '요청한 기능을 찾을 수 없습니다.')))
  app.use(express.static(staticDir, { dotfiles: 'deny' }))
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof AppError) res.status(err.status).json({ error: err.message })
    else if (err.status === 413) res.status(413).json({ error: '문서가 너무 큽니다.' })
    else if (err.status === 400) res.status(400).json({ error: '요청 형식을 확인해 주세요.' })
    else
      res.status(500).json({ error: '서버에서 요청을 처리할 수 없습니다. 저장소 상태를 확인해 주세요.' })
  }
  app.use(errors)
  return app
}
