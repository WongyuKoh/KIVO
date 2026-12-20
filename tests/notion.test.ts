import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { request } from 'node:http'
import { text } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import express, { type ErrorRequestHandler } from 'express'
import { notionCallbackLanding, notionRouter } from '../server/notion.ts'
import { AppError } from '../shared/model.ts'
import type { NotionSpace } from '../shared/notion.ts'

const bot = '9550f350-009a-4dd1-9107-6a85c16861c8'
const other = 'eac031e2-6baf-4f80-9751-8b281ea56f5b'
const page = 'cb9c872b-056f-4a4e-97c2-825e72e7ebb2'
const session = 'kivo=' + '1'.repeat(64)
const user = { object: 'user', id: bot, type: 'bot', bot: { workspace_name: '팀 문서' } }
const grant = {
  bot_id: bot,
  workspace_name: '개발팀',
  access_token: 'private-access',
  refresh_token: 'private-refresh',
}
const empty = { results: [], has_more: false, next_cursor: null }
const failure = '/?notionError=1'
const api = 'https://api.notion.com/v1/'

async function fixture(t: TestContext, password = false) {
  delete process.env.KIVO_NOTION_CLIENT_ID
  delete process.env.KIVO_NOTION_CLIENT_SECRET
  delete process.env.KIVO_NOTION_REDIRECT_URI
  delete process.env.KIVO_SECURE_COOKIE
  const replies: (Response | Error | (() => Promise<Response>))[] = []
  const calls: { url: string; method?: string; authorization: string | null; body: unknown }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers)
    calls.push({
      url,
      method: options.method,
      authorization: headers.get('authorization'),
      body: options.body && JSON.parse(String(options.body)),
    })
    assert.equal(headers.get('notion-version'), '2026-12-01')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    assert.ok(reply, '예상하지 않은 외부 요청')
    return typeof reply === 'function' ? reply() : reply
  })

  const app = express()
  app.use(express.json())
  if (password) {
    app.get('/api/notion/callback', notionCallbackLanding)
    app.use((req, res, next) => {
      if (req.headers.cookie?.includes(session)) return next()
      res.sendStatus(401)
    })
  }
  app.use('/api/notion', notionRouter())
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof AppError) res.status(error.status).json({ error: error.message })
    else res.sendStatus(500)
  }
  app.use(errors)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const port = address.port
  const redirect = 'http://127.0.0.1:' + port + '/api/notion/callback'
  function enableOAuth(uri = redirect) {
    process.env.KIVO_NOTION_CLIENT_ID = 'test-client'
    process.env.KIVO_NOTION_CLIENT_SECRET = 'private-client-secret'
    process.env.KIVO_NOTION_REDIRECT_URI = uri
  }

  async function send(path: string, body?: unknown, headers: Record<string, string | undefined> = {}) {
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/api/notion/' + path,
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...headers },
    })
    req.end(JSON.stringify(body))
    const [response] = await once(req, 'response')
    const raw = await text(response)
    assert.doesNotMatch(raw, /private-|upstream-detail/)
    return {
      status: response.statusCode as number,
      headers: response.headers as import('node:http').IncomingHttpHeaders,
      raw,
      json: () => JSON.parse(raw),
    }
  }

  async function connect() {
    replies.push(Response.json(user))
    const result = await send('connect', { token: 'private-token', name: '대체 이름' })
    assert.equal(result.status, 200)
    return result.json() as NotionSpace
  }

  async function authorize(cookie = '') {
    const start = await send('authorize', {}, { cookie })
    assert.equal(start.status, 200)
    const url = new URL(start.json().url)
    const state = url.searchParams.get('state')
    assert.match(state!, /^[a-f0-9]{64}$/)
    const setCookie = start.headers['set-cookie']![0]
    return {
      url,
      setCookie,
      nonce: setCookie.split(';')[0],
      path: 'callback?code=private-code&state=' + state,
    }
  }
  return { send, connect, authorize, redirect, enableOAuth, calls, replies }
}

test('토큰별 워크스페이스를 메모리에서 연결하고 같은 봇을 다시 연결하면 기존 ID를 유지한다', async (t) => {
  const { send, calls, replies, connect } = await fixture(t)
  assert.deepEqual((await send('spaces')).json(), { spaces: [], oauth: false })
  const first = await connect()
  assert.deepEqual(first, { id: first.id, name: '팀 문서' })
  assert.notEqual(first.id, bot)
  assert.deepEqual(calls[0], {
    url: api + 'users/me',
    method: 'GET',
    authorization: 'Bearer private-token',
    body: undefined,
  })
  replies.push(Response.json({ ...user, id: other, bot: { workspace_name: null } }))
  const second = (await send('connect', { token: 'private-pat', name: ' 개인 ' })).json()
  assert.notEqual(first.id, second.id)
  assert.deepEqual(second, { id: second.id, name: '개인' })
  replies.push(Response.json(user))
  assert.deepEqual((await send('connect', { token: 'private-renewed' })).json(), first)
  const list = await send('spaces')
  assert.equal(list.headers['cache-control'], 'no-store')
  assert.deepEqual(list.json(), { spaces: [first, second], oauth: false })
  replies.push(Response.json(empty), Response.json(empty))
  assert.equal((await send(first.id + '/pages')).status, 200)
  assert.equal((await send(second.id + '/pages')).status, 200)
  assert.deepEqual(
    calls.slice(-2).map((c) => c.authorization),
    ['Bearer private-renewed', 'Bearer private-pat'],
  )
  assert.deepEqual((await send('disconnect', { id: first.id })).json(), { ok: true })
  assert.equal((await send(first.id + '/pages')).status, 404)
  assert.deepEqual((await send('spaces')).json().spaces, [second])
  assert.equal(calls.length, 5)
})

test('페이지 제목과 상위 페이지를 추출하고 커서를 변형 없이 전달하며 Markdown 일부 반환을 표시한다', async (t) => {
  const { send, calls, replies, connect } = await fixture(t)
  const { id } = await connect()
  const cursor = 'list/a+b==?x=1&x=2'
  const url = 'https://app.notion.com/p/' + page
  replies.push(
    Response.json({
      results: [
        {
          object: 'page',
          id: page,
          url,
          parent: { type: 'page_id', page_id: other },
          properties: {
            제목: { type: 'title', title: [{ plain_text: '출시 ' }, { plain_text: '기획' }] },
          },
        },
        { object: 'page', id: other, url: 'javascript:alert(1)', properties: {} },
        { object: 'page', id: bot, in_trash: true },
        { object: 'data_source', id: bot },
      ],
      has_more: true,
      next_cursor: cursor,
    }),
  )
  const path = id + '/pages'
  assert.deepEqual((await send(path)).json(), {
    pages: [
      { id: page, url, title: '출시 기획', parentId: other },
      { id: other, url: 'https://app.notion.com/p/' + other, title: '제목 없음' },
    ],
    nextCursor: cursor,
  })
  const search = { filter: { property: 'object', value: 'page' }, page_size: 100 }
  assert.deepEqual(calls[1], {
    url: api + 'search',
    method: 'POST',
    authorization: 'Bearer private-token',
    body: search,
  })
  replies.push(Response.json(empty))
  assert.deepEqual((await send(path + '?cursor=' + encodeURIComponent(cursor))).json(), {
    pages: [],
    nextCursor: null,
  })
  assert.deepEqual(calls[2].body, { ...search, start_cursor: cursor })
  const content = { markdown: '## 안녕하세요', truncated: true }
  replies.push(Response.json({ ...content, unknown_block_ids: [other] }))
  assert.deepEqual((await send(path + '/' + page.replaceAll('-', ''))).json(), content)
  assert.deepEqual(calls[3], {
    url: api + 'pages/' + page + '/markdown',
    method: 'GET',
    authorization: 'Bearer private-token',
    body: undefined,
  })
})

test('잘못된 토큰, 주소, ID, 경로, 중복 커서를 Notion 호출 전에 거절한다', async (t) => {
  const { send, calls, connect, enableOAuth } = await fixture(t)
  for (const token of ['', 33, 'bad\nheader', 'a'.repeat(4097)]) {
    assert.equal((await send('connect', { token })).status, 400)
  }
  const host = 'untrusted.invalid'
  for (const headers of [{ host }, { host, 'x-forwarded-proto': 'https' }]) {
    assert.equal((await send('connect', { token: 'private-pat' }, headers)).status, 403)
  }
  enableOAuth('http://untrusted.invalid/api/notion/callback')
  assert.equal((await send('spaces')).json().oauth, false)
  assert.equal((await send('authorize', {})).status, 503)
  assert.equal(calls.length, 0)
  const { id } = await connect()
  for (const suffix of ['/..%2Fusers%2Fme', '/abc', '/' + page + '%3Fx', '?cursor=a&cursor=b']) {
    assert.equal((await send(id + '/pages' + suffix)).status, 400)
  }
  assert.equal((await send('missing/pages')).status, 404)
  assert.equal(calls.length, 1)
})

test('Notion 인증·권한·오류 세부 내용을 숨기고 Retry-After 동안 추가 호출을 막는다', async (t) => {
  const { send, calls, replies, connect } = await fixture(t)
  const error = (status: number) =>
    Response.json({ message: 'upstream-detail' }, { status, headers: { 'retry-after': '60' } })
  replies.push(error(401))
  assert.equal((await send('connect', { token: 'private-invalid' })).status, 403)
  assert.deepEqual((await send('spaces')).json().spaces, [])
  const { id } = await connect()
  replies.push(
    error(403),
    error(404),
    error(500),
    new Error('upstream-detail'),
    Response.json({}),
    error(529),
  )
  for (const status of [403, 404, 502, 502, 502, 429, 429]) {
    const response = await send(id + '/pages')
    assert.equal(response.status, status)
    if (status === 429) assert.ok(Number(response.headers['retry-after']) > 0)
  }
  assert.equal(calls.length, 8)
})

test('OAuth는 세션·쿠키와 일치하는 1회용 state만 교환하고 Strict 로그인 쿠키를 유지한다', async (t) => {
  const { send, authorize, enableOAuth, calls, replies, redirect } = await fixture(t, true)
  enableOAuth()
  const loggedIn = { cookie: session }
  assert.equal((await send('spaces')).status, 401)
  assert.equal((await send('spaces', undefined, loggedIn)).json().oauth, true)
  const { url, nonce, setCookie, path } = await authorize(session)
  assert.equal(url.origin + url.pathname, api + 'oauth/authorize')
  assert.equal(url.searchParams.get('redirect_uri'), redirect)
  assert.equal(url.searchParams.get('client_id'), 'test-client')
  assert.equal(url.searchParams.get('owner'), 'user')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.match(setCookie, /Path=\/api\/notion\/callback/)
  assert.equal((await send(path, undefined, loggedIn)).headers.location, failure)
  const headers = { cookie: session + '; ' + nonce }
  assert.equal((await send(path + 'x', undefined, headers)).headers.location, failure)
  const landing = await send(path, undefined, { cookie: nonce, 'sec-fetch-site': 'cross-site' })
  assert.match(landing.raw, /http-equiv="refresh"/)
  assert.equal(calls.length, 0)
  replies.push(Response.json(grant))
  const success = await send(path, undefined, headers)
  const [space] = (await send('spaces', undefined, loggedIn)).json().spaces
  assert.deepEqual(space, { name: '개발팀', id: space.id })
  assert.equal(success.headers.location, '/?notion=' + space.id)
  assert.equal((await send(path, undefined, headers)).headers.location, failure)
  assert.deepEqual(calls, [
    {
      url: api + 'oauth/token',
      method: 'POST',
      authorization: 'Basic ' + Buffer.from('test-client:private-client-secret').toString('base64'),
      body: { grant_type: 'authorization_code', code: 'private-code', redirect_uri: redirect },
    },
  ])
})

test('다른 로그인, 취소, 만료, 교환 실패 시 코드를 노출하거나 연결을 추가하지 않는다', async (t) => {
  const { send, authorize, enableOAuth, calls, replies } = await fixture(t)
  enableOAuth()
  const first = await authorize(session)
  const denied = await send(first.path, undefined, { cookie: first.nonce })
  assert.equal(denied.headers.location, failure)
  const headers = { cookie: first.nonce + '; ' + session }
  assert.equal(
    (await send(first.path + '&error=access_denied', undefined, headers)).headers.location,
    failure,
  )
  assert.equal((await send(first.path, undefined, headers)).headers.location, failure)
  const second = await authorize()
  replies.push(Response.json({ message: 'upstream-detail' }, { status: 400 }))
  assert.equal((await send(second.path, undefined, { cookie: second.nonce })).headers.location, failure)
  const third = await authorize()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 11 * 60_000)
  assert.equal((await send(third.path, undefined, { cookie: third.nonce })).headers.location, failure)
  assert.equal(calls.length, 1)
  assert.deepEqual((await send('spaces')).json().spaces, [])
})

test('OAuth 접근 토큰 만료 시 갱신하고 다시 받은 두 토큰을 같은 워크스페이스에 적용한다', async (t) => {
  const { send, authorize, enableOAuth, calls, replies } = await fixture(t)
  enableOAuth()
  const { path, nonce } = await authorize()
  replies.push(Response.json(grant))
  const success = await send(path, undefined, { cookie: nonce })
  const pages = success.headers.location!.split('=')[1] + '/pages'
  const renew = { ...grant, access_token: 'private-new', refresh_token: 'private-next' }
  replies.push(new Response(null, { status: 401 }), Response.json(renew), Response.json(empty))
  assert.equal((await send(pages)).status, 200)
  assert.equal(calls[1].authorization, 'Bearer private-access')
  assert.equal(calls[2].url, api + 'oauth/token')
  assert.deepEqual(calls[2].body, { grant_type: 'refresh_token', refresh_token: 'private-refresh' })
  assert.equal(calls[3].authorization, 'Bearer private-new')
  replies.push(
    new Response(null, { status: 401 }),
    Response.json(grant),
    new Response(null, { status: 401 }),
  )
  assert.equal((await send(pages)).status, 403)
  assert.deepEqual(calls[5].body, { grant_type: 'refresh_token', refresh_token: 'private-next' })
  assert.equal(calls.length, 7)
})

test('로컬 HTTPS 프록시에서는 같은 공개 주소로 복귀하고 보안 쿠키를 사용한다', async (t) => {
  const { send, enableOAuth } = await fixture(t)
  process.env.KIVO_SECURE_COOKIE = 'true'
  const host = 'kivo.example'
  const headers = { host, 'x-forwarded-proto': 'https' }
  enableOAuth('https://' + host + '/api/notion/callback')
  assert.equal((await send('authorize', {}, { host })).status, 403)
  const start = await send('authorize', {}, headers)
  assert.equal(start.status, 200)
  assert.match(start.headers['set-cookie']![0], /Secure/)
})

test('연결 해제 전에 시작한 요청도 해제 후에는 본문을 반환하지 않는다', { timeout: 3000 }, async (t) => {
  const { connect, send, replies } = await fixture(t)
  const { id } = await connect()
  let finish!: (response: Response) => void
  const started = new Promise<void>((resolve) => {
    replies.push(
      () =>
        new Promise<Response>((complete) => {
          finish = complete
          resolve()
        }),
    )
  })
  const reading = send(id + '/pages/' + page)
  await started
  assert.equal((await send('disconnect', { id })).status, 200)
  finish(Response.json({ markdown: 'private-content', truncated: false }))
  assert.equal((await reading).status, 404)
})
