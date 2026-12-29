import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
      body:
        headers.get('content-type') === 'application/x-www-form-urlencoded'
          ? Object.fromEntries(new URLSearchParams(String(options.body)))
          : options.body && JSON.parse(String(options.body)),
    })
    if (url.startsWith(api)) assert.equal(headers.get('notion-version'), '2026-12-01')
    else assert.equal(new URL(url).origin, 'https://mcp.notion.com')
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
  const config = await realpath(await mkdtemp(join(tmpdir(), 'kivo-notion-')))
  t.after(() => rm(config, { recursive: true, force: true }))
  let router = notionRouter(config)
  function restart() {
    router = notionRouter(config)
  }
  app.use('/api/notion', (req, res, next) => router(req, res, next))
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

  async function send(
    path: string,
    body?: unknown,
    headers: Record<string, string | undefined> = {},
    method = body ? 'POST' : 'GET',
  ) {
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/api/notion/' + path,
      method,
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
  return { send, connect, authorize, redirect, enableOAuth, calls, replies, config, restart }
}

test('여러 워크스페이스를 복원하고 같은 봇을 다시 연결하면 기존 ID를 유지한다', async (t) => {
  const { send, calls, replies, connect, restart } = await fixture(t)
  assert.deepEqual((await send('spaces')).json(), { spaces: [], oauth: true, search: true })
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
  restart()
  const list = await send('spaces')
  assert.equal(list.headers['cache-control'], 'no-store')
  assert.deepEqual(list.json(), { spaces: [first, second], oauth: true, search: true })
  assert.equal((await send(first.id + '/database/' + other)).status, 403)
  replies.push(Response.json(empty), Response.json(empty))
  assert.equal((await send(first.id + '/pages')).status, 200)
  assert.equal((await send(second.id + '/pages')).status, 200)
  assert.deepEqual(
    calls.slice(-2).map((c) => c.authorization),
    ['Bearer private-renewed', 'Bearer private-pat'],
  )
  assert.deepEqual((await send('disconnect', { id: first.id })).json(), { ok: true })
  restart()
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
  const { send, authorize, enableOAuth, calls, replies, restart } = await fixture(t)
  enableOAuth()
  const { path, nonce } = await authorize()
  replies.push(Response.json(grant))
  const success = await send(path, undefined, { cookie: nonce })
  const pages = success.headers.location!.split('=')[1] + '/pages'
  restart()
  const renew = { ...grant, access_token: 'private-new', refresh_token: 'private-next' }
  replies.push(new Response(null, { status: 401 }), Response.json(renew), Response.json(empty))
  assert.equal((await send(pages)).status, 200)
  assert.equal(calls[1].authorization, 'Bearer private-access')
  assert.equal(calls[2].url, api + 'oauth/token')
  assert.deepEqual(calls[2].body, { grant_type: 'refresh_token', refresh_token: 'private-refresh' })
  assert.equal(calls[3].authorization, 'Bearer private-new')
  restart()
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

test('외부 주소에서는 복귀 주소를 고정해야 계정 로그인을 허용한다', async (t) => {
  const { send, calls } = await fixture(t)
  process.env.KIVO_SECURE_COOKIE = 'true'
  const headers = { host: 'kivo.example', 'x-forwarded-proto': 'https' }
  const enabled = async () => (await send('spaces', undefined, headers)).json().oauth
  assert.equal(await enabled(), false)
  assert.equal((await send('authorize', {}, headers)).status, 503)
  process.env.KIVO_NOTION_REDIRECT_URI = 'https://kivo.example/api/notion/callback'
  assert.equal(await enabled(), true)
  assert.equal(
    (await send('spaces', undefined, { ...headers, host: 'other.example' })).json().oauth,
    false,
  )
  process.env.KIVO_NOTION_CLIENT_ID = 'incomplete'
  assert.equal(await enabled(), false)
  assert.equal(calls.length, 0)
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

const issuer = 'https://mcp.notion.com'
const resource = issuer + '/mcp'

function mcpRegistration() {
  return [
    Response.json({ resource, authorization_servers: [issuer] }),
    Response.json({
      issuer,
      authorization_endpoint: issuer + '/authorize',
      token_endpoint: issuer + '/token',
      registration_endpoint: issuer + '/register',
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
    }),
    Response.json({ client_id: 'kivo-test' }),
  ]
}

function rpc(id: number, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result })
}

test('개인 토큰 없이 로컬 로그인에 들어가고 발급자와 세션이 모두 일치해야 로그인한다', async (t) => {
  const { send, authorize, calls, replies, redirect } = await fixture(t, true)
  replies.push(...mcpRegistration())
  const headers = { cookie: session }
  const params = '&iss=' + encodeURIComponent(issuer)
  assert.equal((await send('spaces', undefined, headers)).json().oauth, true)
  for (const iss of ['', '&iss=https%3A%2F%2Fexample.com']) {
    const { nonce, path } = await authorize(session)
    const cookie = nonce + '; ' + session
    assert.equal((await send(path + iss, undefined, { cookie })).headers.location, failure)
    assert.equal((await send(path + params, undefined, { cookie })).headers.location, failure)
  }
  const flow = await authorize(session)
  assert.equal((await send(flow.path + params, undefined, headers)).headers.location, failure)
  assert.equal(flow.url.searchParams.get('redirect_uri'), redirect)
  assert.equal(flow.url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(calls.length, 3)
  const names = ['notion-list-pages', 'notion-fetch', 'notion-search', 'notion-get-self']
  replies.push(
    Response.json({ access_token: 'private-mcp', workspace_id: other, token_type: 'bearer' }),
    rpc(1, { tools: names.map((name) => ({ name })), ttlMs: 60_000 }),
    rpc(2, {
      content: [{ type: 'text', text: JSON.stringify({ workspace: { id: other, name: '문서 공간' } }) }],
    }),
    rpc(3, {
      structuredContent: {
        pages: [
          { type: 'page', title: '자료', url: 'https://www.notion.so/' + page.replaceAll('-', '') },
        ],
      },
    }),
    rpc(4, { structuredContent: { text: '<page><content>내용</content></page>' } }),
  )
  const cookie = flow.nonce + '; ' + session
  const redirected = await send(flow.path + params, undefined, { cookie })
  assert.match(redirected.headers.location!, /^\/\?notion=[a-f0-9-]+$/)
  const id = redirected.headers.location!.split('=')[1]
  const [space] = (await send('spaces', undefined, headers)).json().spaces
  assert.equal(space.name, '문서 공간')
  assert.equal(space.id, id)
  assert.ok(space.sections.includes('recent'))
  assert.equal('database' in space, false)
  assert.equal((await send(flow.path + params, undefined, { cookie })).headers.location, failure)
  assert.equal(calls[3].url, issuer + '/token')
  assert.equal(calls[3].authorization, null)
  const path = id + '/pages'
  const list = await send(path + '?source=favorites', undefined, headers)
  assert.equal(list.json().pages[0].id, page)
  const body = await send(path + '/' + page, undefined, headers)
  assert.deepEqual(body.json(), { markdown: '내용', truncated: false })
  assert.equal(calls.length, 8)
  for (const call of calls.slice(4)) {
    assert.equal(call.url, resource)
    assert.equal(call.authorization, 'Bearer private-mcp')
  }
  assert.deepEqual(
    calls.slice(5).map(({ body }) => (body as { params: { name: string } }).params.name),
    ['notion-get-self', 'notion-list-pages', 'notion-fetch'],
  )
})

test('데이터베이스 API는 지원하는 연결에서만 행을 읽고 사용량 소진 시 같은 소스를 검색한다', async (t) => {
  const { send, authorize, calls, replies } = await fixture(t, true)
  replies.push(...mcpRegistration())
  const { path, nonce } = await authorize(session)
  const scoped = { properties: { data_source_url: { type: 'string' } } }
  replies.push(
    Response.json({ access_token: 'private-mcp', workspace_id: other, workspace_name: '자료실' }),
    rpc(1, {
      tools: [
        { name: 'notion-fetch' },
        { name: 'notion-search', inputSchema: scoped },
        {
          name: 'notion-query-data-sources',
          inputSchema: { properties: { data: { anyOf: [scoped] } } },
        },
      ],
      ttlMs: 60_000,
    }),
  )
  const headers = { cookie: session }
  await send(path + '&iss=' + encodeURIComponent(issuer), undefined, { cookie: nonce + '; ' + session })
  const [space] = (await send('spaces', undefined, headers)).json().spaces
  assert.equal(space.database, true)
  const id = space.id
  const database = id + '/database/'
  assert.equal((await send(database + bot)).status, 401)
  for (const suffix of ['self', encodeURIComponent('collection://' + bot), bot + '?query=abc']) {
    assert.equal((await send(database + suffix, undefined, headers)).status, 400)
  }
  assert.equal(calls.length, 5)
  const data_source_url = 'collection://' + bot
  replies.push(
    rpc(2, {
      isError: true,
      structuredContent: {
        error: { code: 'usage_limit_reached', message: 'private-detail', retry_after_seconds: 60 },
      },
    }),
    rpc(3, {
      structuredContent: {
        type: 'workspace_search',
        results: [{ type: 'page', id: page, title: '회의', highlight: 'private-content' }],
      },
    }),
  )
  const rows = await send(database + bot, undefined, headers)
  assert.equal(rows.headers['cache-control'], 'no-store')
  assert.deepEqual(rows.json(), {
    pages: [{ id: page, title: '회의', url: 'https://app.notion.com/p/' + page }],
    nextCursor: null,
  })
  assert.deepEqual(
    calls.slice(5).map(({ body }) => {
      const { name, arguments: args } = (body as { params: { name: string; arguments: unknown } }).params
      return { name, args }
    }),
    [
      {
        name: 'notion-query-data-sources',
        args: { data: { mode: 'rows', data_source_url, limit: 15 } },
      },
      {
        name: 'notion-search',
        args: {
          query: '',
          data_source_url,
          sort: 'last_edited',
          page_size: 15,
          max_highlight_length: 0,
        },
      },
    ],
  )
  replies.push(
    rpc(4, {
      isError: true,
      structuredContent: { error: { code: 'rate_limited', retry_after_seconds: 33 } },
    }),
  )
  const limited = await send(database + bot, undefined, headers)
  assert.equal(limited.status, 429)
  assert.equal(limited.headers['retry-after'], '33')
  assert.equal(calls.length, 8)
  assert.equal((calls[7].body as { params: { name: string } }).params.name, 'notion-search')
})

test('첨부 미디어는 Range로 스트리밍하고 큰 파일은 Notion 링크로 이동하며 임의 주소는 거절한다', async (t) => {
  const { send, authorize, calls, replies } = await fixture(t, true)
  replies.push(...mcpRegistration())
  const { path, nonce } = await authorize(session)
  replies.push(
    Response.json({ access_token: 'private-mcp', workspace_id: other, workspace_name: '미디어' }),
    rpc(1, {
      tools: [
        { name: 'notion-fetch' },
        { name: 'notion-search' },
        { name: 'notion-get-file-content' },
        { name: 'notion-get-file-download-urls' },
      ],
      ttlMs: 60_000,
    }),
  )
  const headers = { cookie: session }
  await send(path + '&iss=' + encodeURIComponent(issuer), undefined, { cookie: nonce + '; ' + session })
  const [space] = (await send('spaces', undefined, headers)).json().spaces
  const id = space.id
  const source = 'notion-file-block://' + bot + '/' + page + '?space_id=' + other + '&name=diagram.png'
  const file = id + '/file?source=' + encodeURIComponent(source)
  assert.equal((await send(file)).status, 401)
  for (const bad of ['https://evil.test/file', 'notion-file-block://' + bot]) {
    assert.equal(
      (await send(id + '/file?source=' + encodeURIComponent(bad), undefined, headers)).status,
      400,
    )
  }
  replies.push(
    rpc(2, {
      content: [
        {
          type: 'image',
          mimeType: 'image/png',
          data: Buffer.from('abcdefghijklmnop').toString('base64'),
        },
      ],
    }),
  )
  const info = await send(file, undefined, headers, 'HEAD')
  assert.equal(info.status, 200)
  assert.equal(info.headers['content-type'], 'image/png')
  assert.equal(info.headers['content-length'], '16')
  assert.equal(info.raw, '')
  const full = await send(file, undefined, headers)
  assert.equal(full.status, 200)
  assert.equal(full.headers['content-type'], 'image/png')
  assert.equal(full.headers['accept-ranges'], 'bytes')
  assert.equal(full.headers['content-length'], '16')
  assert.equal(full.headers['x-content-type-options'], 'nosniff')
  assert.match(String(full.headers['content-security-policy']), /default-src 'none'.*sandbox/)
  assert.equal(full.raw, 'abcdefghijklmnop')
  const part = await send(file, undefined, { ...headers, range: 'bytes=2-5' })
  assert.equal(part.status, 206)
  assert.equal(part.headers['content-range'], 'bytes 2-5/16')
  assert.equal(part.headers['content-length'], '4')
  assert.equal(part.raw, 'cdef')
  const suffix = await send(file, undefined, { ...headers, range: 'bytes=-4' })
  assert.equal(suffix.status, 206)
  assert.equal(suffix.raw, 'mnop')
  assert.equal((await send(file, undefined, { ...headers, range: 'bytes=16-20' })).status, 416)
  assert.equal(
    calls.filter(
      (call) =>
        (call.body as { params?: { name?: string } })?.params?.name === 'notion-get-file-content',
    ).length,
    1,
  )
  const large = 'notion-file-block://' + bot + '/' + other + '?space_id=' + page + '&name=clip.mp4'
  const largePath = id + '/file?source=' + encodeURIComponent(large)
  replies.push(
    rpc(3, { isError: true, content: [{ type: 'text', text: 'private-too-large' }] }),
    rpc(4, {
      structuredContent: {
        files: [{ reference: large, url: 'https://app.notion.com/file?table=block&id=abc' }],
        unresolved: [],
      },
    }),
  )
  const largeInfo = await send(largePath, undefined, headers, 'HEAD')
  assert.equal(largeInfo.status, 302)
  assert.equal(largeInfo.headers.location, 'https://app.notion.com/file?table=block&id=abc')
  assert.equal(largeInfo.raw, '')
  const redirect = await send(largePath, undefined, headers)
  assert.equal(redirect.status, 302)
  assert.equal(redirect.headers.location, 'https://app.notion.com/file?table=block&id=abc')
  assert.deepEqual(
    calls.slice(-2).map(({ body }) => (body as { params: { name: string } }).params.name),
    ['notion-get-file-content', 'notion-get-file-download-urls'],
  )
})

test('Notion REST 검색은 전체 공간에서 제목을 찾고 잘못된 목록 요청은 보내지 않는다', async (t) => {
  const { send, connect, replies, calls } = await fixture(t)
  const { id } = await connect()
  const path = id + '/pages'
  replies.push(Response.json(empty))
  assert.equal((await send(path + '?query=' + encodeURIComponent('프로젝트'))).status, 200)
  assert.deepEqual(calls.at(-1)?.body, {
    page_size: 100,
    filter: { property: 'object', value: 'page' },
    query: '프로젝트',
  })
  for (const suffix of ['?query=a&query=b', '?source=private', '?query=' + 'x'.repeat(201)]) {
    assert.equal((await send(path + suffix)).status, 400)
  }
  assert.equal(calls.length, 2)
})

test('계정 로그인과 갱신 후 재시작해도 같은 ID와 최신 토큰으로 열고, 해제하면 사라진다', async (t) => {
  const { send, calls, authorize, replies, restart } = await fixture(t, true)
  replies.push(...mcpRegistration())
  const { path, nonce } = await authorize(session)
  const headers = { cookie: session }
  const tools = () =>
    rpc(1, {
      tools: [{ name: 'notion-fetch' }, { name: 'notion-list-pages' }],
      ttlMs: 60_000,
    })
  replies.push(Response.json({ ...grant, workspace_id: other, expires_in: 3600 }), tools())
  const callback = path + '&iss=' + encodeURIComponent(issuer)
  const login = await send(callback, undefined, { cookie: session + '; ' + nonce })
  const list = async () => (await send('spaces', undefined, headers)).json().spaces
  const original = await list()
  assert.equal(original.length, 1)
  const [{ id }] = original
  assert.equal(login.headers.location, '/?notion=' + id)
  const pages = id + '/pages'
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 3600_000)
  restart()
  assert.equal((await send('spaces')).status, 401)
  assert.equal(
    (await send(callback, undefined, { cookie: session + '; ' + nonce })).headers.location,
    failure,
  )
  assert.deepEqual(await list(), original)
  assert.equal(calls.length, 5)
  replies.push(
    Response.json({ access_token: 'private-new', refresh_token: 'private-rotated' }),
    tools(),
    rpc(2, { structuredContent: { pages: [] } }),
  )
  assert.equal((await send(pages, undefined, headers)).status, 200)
  assert.equal(calls[5].url, issuer + '/token')
  assert.deepEqual(calls[5].body, {
    grant_type: 'refresh_token',
    refresh_token: grant.refresh_token,
    client_id: 'kivo-test',
    resource,
  })
  assert.equal(calls[6].authorization, 'Bearer private-new')
  restart()
  assert.deepEqual(await list(), original)
  replies.push(
    new Response(null, { status: 401 }),
    Response.json({ access_token: 'private-newer', refresh_token: 'private-rotated-again' }),
    tools(),
    rpc(2, { structuredContent: { pages: [] } }),
  )
  assert.equal((await send(pages, undefined, headers)).status, 200)
  assert.equal(calls[8].authorization, 'Bearer private-new')
  assert.equal((calls[9].body as { refresh_token: string }).refresh_token, 'private-rotated')
  assert.equal(calls[11].authorization, 'Bearer private-newer')
  assert.equal((await send('disconnect', { id }, headers)).status, 200)
  restart()
  assert.deepEqual(await list(), [])
  assert.equal((await send(pages, undefined, headers)).status, 404)
  assert.equal(calls.length, 12)
})

test('저장 실패 시 연결 해제를 성공으로 표시하지 않고 권한을 고치면 다시 복원한다', async (t) => {
  const { connect, config, send, restart } = await fixture(t)
  const first = await connect()
  const directory = join(config, 'notion-default')
  await chmod(directory, 0o755)
  assert.equal((await send('disconnect', first)).status, 503)
  assert.deepEqual((await send('spaces')).json().spaces, [first])
  restart()
  assert.equal((await send('spaces')).status, 503)
  await chmod(directory, 0o700)
  assert.deepEqual((await send('spaces')).json().spaces, [first])
})

test('진행 중이던 토큰 갱신은 해제된 연결을 다시 저장하지 않는다', { timeout: 5000 }, async (t) => {
  const { send, authorize, replies, enableOAuth, restart } = await fixture(t)
  enableOAuth()
  const { path, nonce } = await authorize()
  replies.push(Response.json(grant))
  const login = await send(path, undefined, { cookie: nonce })
  const id = login.headers.location!.split('=')[1]
  restart()
  let complete!: (value: Response) => void
  const started = new Promise<void>((resolve) => {
    replies.push(
      new Response(null, { status: 401 }),
      () =>
        new Promise<Response>((finish) => {
          complete = finish
          resolve()
        }),
      Response.json(empty),
    )
  })
  const pending = send(id + '/pages')
  await started
  assert.equal((await send('disconnect', { id })).status, 200)
  complete(Response.json({ ...grant, access_token: 'private-replaced' }))
  assert.equal((await pending).status, 404)
  restart()
  assert.deepEqual((await send('spaces')).json().spaces, [])
})

test('재시작 뒤 일시적인 네트워크 오류는 재시도하고 승인이 취소된 로그인은 지운다', async (t) => {
  const { send, authorize, replies, restart } = await fixture(t)
  replies.push(...mcpRegistration())
  const { path, nonce } = await authorize()
  replies.push(
    Response.json({ ...grant, workspace_id: other }),
    rpc(1, { tools: [{ name: 'notion-fetch' }, { name: 'notion-list-pages' }] }),
  )
  const login = await send(path + '&iss=' + encodeURIComponent(issuer), undefined, { cookie: nonce })
  const pages = login.headers.location!.split('=')[1] + '/pages'
  restart()
  replies.push(new Error('upstream-detail'))
  assert.equal((await send(pages)).status, 502)
  assert.equal((await send('spaces')).json().spaces.length, 1)
  replies.push(
    new Response(null, { status: 401 }),
    Response.json({ error: 'invalid_grant' }, { status: 400 }),
  )
  assert.equal((await send(pages)).status, 403)
  restart()
  assert.deepEqual((await send('spaces')).json().spaces, [])
})
