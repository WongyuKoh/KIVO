import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createNotionMcpClient, restoreMcpSession, type SavedMcp } from '../server/notionMcpClient.ts'
import { AppError } from '../shared/model.ts'

const issuer = 'https://mcp.notion.com'
const resource = issuer + '/mcp'
const redirect = 'http://localhost:9000/api/notion/callback'
const info = { resource, authorization_servers: [issuer] }
const metadata = {
  issuer,
  authorization_endpoint: issuer + '/authorize',
  registration_endpoint: issuer + '/register',
  token_endpoint: issuer + '/token',
  token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
  code_challenge_methods_supported: ['S256'],
}
const grant = {
  token_type: 'bearer',
  access_token: 'private-access',
  refresh_token: 'private-refresh',
  workspace_id: 'workspace',
  workspace_name: '개발팀',
  bot_id: 'bot',
  user_id: 'private-user',
}
const tools = { tools: [{ name: 'notion-fetch' }], ttlMs: 60_000, cacheScope: 'private' }
const content = { content: [{ type: 'text', text: '안내' }], structuredContent: { title: '안내' } }

function rpc(id: number, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result })
}

function problem(status: number) {
  return (error: unknown) => {
    assert.ok(error instanceof AppError)
    assert.equal(error.status, status)
    assert.doesNotMatch(String(error) + JSON.stringify(error), /private-|upstream/)
    return true
  }
}

function fixture(t: TestContext) {
  const client = createNotionMcpClient()
  const replies: (Response | Error | Promise<Response>)[] = []
  const calls: { url: string; method: string; headers: Headers; body: string; init: RequestInit }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: String(init.body),
      init,
    })
    const next = replies.shift()
    if (next instanceof Error) throw next
    assert.ok(next, '예상하지 않은 외부 요청')
    return next
  })
  t.after(() => {
    assert.equal(replies.length, 0)
    for (const { url, init, headers } of calls) {
      assert.equal(new URL(url).origin, issuer)
      assert.equal(init.redirect, 'error')
      assert.ok(init.signal instanceof AbortSignal)
      if (url !== resource) assert.equal(headers.get('authorization'), null)
    }
  })
  function registration() {
    replies.push(Response.json(info), Response.json(metadata), Response.json({ client_id: 'kivo-id' }))
  }
  async function connect(token: object = grant, onCredentials?: (value: SavedMcp) => Promise<void>) {
    registration()
    replies.push(Response.json(token))
    const pending = await client.authorize(redirect, 'state')
    return pending.finish('private-code', onCredentials)
  }
  return { client, registration, connect, replies, calls }
}

test('콜백별 공개 클라이언트 등록을 공유하고 로그인마다 고유한 PKCE와 state를 사용한다', async (t) => {
  const { client, registration, replies, calls } = fixture(t)
  registration()
  const [a, b] = await Promise.all([client.authorize(redirect, 'a+b'), client.authorize(redirect, 'b')])
  await client.authorize(redirect, 'c')
  assert.deepEqual(
    calls.map(({ url, method }) => [method, url]),
    [
      ['GET', issuer + '/.well-known/oauth-protected-resource/mcp'],
      ['GET', issuer + '/.well-known/oauth-authorization-server'],
      ['POST', metadata.registration_endpoint],
    ],
  )
  assert.equal(calls[2].headers.get('content-type'), 'application/json')
  assert.deepEqual(JSON.parse(calls[2].body), {
    client_name: 'KIVO',
    redirect_uris: [redirect],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
  const url = new URL(a.url)
  assert.equal(url.origin + url.pathname, metadata.authorization_endpoint)
  const query = url.searchParams
  assert.equal(query.get('state'), 'a+b')
  assert.equal(query.get('resource'), resource)
  assert.equal(query.get('client_id'), 'kivo-id')
  assert.equal(query.get('response_type'), 'code')
  assert.equal(query.get('redirect_uri'), redirect)
  assert.equal(query.get('code_challenge_method'), 'S256')
  assert.equal(query.has('code_verifier'), false)
  assert.notEqual(query.get('code_challenge'), new URL(b.url).searchParams.get('code_challenge'))
  replies.push(Response.json(grant))
  const session = await a.finish('private-code+/=')
  const call = calls[3]
  assert.equal(call.url, metadata.token_endpoint)
  assert.equal(call.method, 'POST')
  assert.equal(call.headers.get('content-type'), 'application/x-www-form-urlencoded')
  const body = new URLSearchParams(call.body)
  const verifier = body.get('code_verifier')!
  assert.match(verifier, /^[\w-]{43,128}$/)
  assert.equal(query.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'))
  assert.deepEqual(Object.fromEntries(body), {
    grant_type: 'authorization_code',
    client_id: 'kivo-id',
    redirect_uri: redirect,
    resource,
    code: 'private-code+/=',
    code_verifier: verifier,
  })
  assert.deepEqual(JSON.parse(JSON.stringify(session)), {
    workspaceName: '개발팀',
    workspaceId: 'workspace',
    botId: 'bot',
  })
  registration()
  const other = 'https://kivo.example/api/notion/callback'
  await client.authorize(other, 'd')
  assert.deepEqual(JSON.parse(calls.at(-1)!.body).redirect_uris, [other])
})

test('리소스, 발급자, 고정 엔드포인트와 공개 PKCE를 검증하고 잘못된 등록은 재사용하지 않는다', async (t) => {
  const { client, replies, registration, calls } = fixture(t)
  const start = () => client.authorize(redirect, 'state')
  const wrong = 'https://other.example/upstream'
  for (const override of [{ resource: issuer }, { authorization_servers: [wrong] }]) {
    replies.push(Response.json({ ...info, ...override }))
    await assert.rejects(start(), problem(502))
  }
  for (const override of [
    { issuer: wrong },
    { authorization_endpoint: wrong },
    { token_endpoint: issuer + '/token?upstream' },
    { registration_endpoint: wrong },
    { protected_resources: [issuer] },
    { code_challenge_methods_supported: ['plain'] },
    { token_endpoint_auth_methods_supported: ['client_secret_basic'] },
  ]) {
    replies.push(Response.json(info), Response.json({ ...metadata, ...override }))
    await assert.rejects(start(), problem(502))
  }
  assert.ok(calls.every(({ method }) => method === 'GET'))
  replies.push(Response.json(info), Response.json(metadata), Response.redirect(wrong))
  await assert.rejects(start(), problem(502))
  replies.push(
    Response.json(info),
    Response.json(metadata),
    Response.json({ client_id: 'kivo-id', redirect_uris: [wrong] }),
  )
  await assert.rejects(start(), problem(502))
  registration()
  await start()
})

test('페이지별 도구 목록을 읽고 허용한 이름과 서버가 제공한 도구의 교집합만 호출한다', async (t) => {
  const { connect, calls, replies } = fixture(t)
  const session = await connect()
  const names = ['notion-get-self', 'notion-list-pages', 'notion-ai-search', 'notion-fetch']
  const cursor = 'next+/=?'
  replies.push(
    rpc(1, {
      resultType: 'complete',
      ttlMs: 60_000,
      tools: [{ name: 'notion-update-page' }, { name: names[0] }],
      nextCursor: cursor,
    }),
    rpc(2, {
      ttlMs: 60_000,
      tools: [...names, 'notion-connector-search', 'notion-fetch-more'].map((name) => ({ name })),
    }),
  )
  assert.deepEqual(await session.tools(), names)
  for (const name of [
    'notion-update-page',
    'notion-connector-search',
    'notion-fetch-more',
    'notion-search',
    '__proto__',
  ]) {
    await assert.rejects(session.call(name, {}), problem(403))
  }
  assert.equal(calls.length, 6)
  assert.equal(JSON.parse(calls[5].body).params.cursor, cursor)
  replies.push(rpc(3, content))
  assert.deepEqual(await session.call('notion-fetch', { id: 'page' }), content)
  for (const [index, { url, method, headers, body }] of calls.slice(4).entries()) {
    const request = JSON.parse(body)
    assert.equal(url, resource)
    assert.equal(method, 'POST')
    assert.equal(request.jsonrpc, '2.0')
    assert.equal(request.id, index + 1)
    assert.equal(request.method, index === 2 ? 'tools/call' : 'tools/list')
    assert.equal(headers.get('mcp-method'), request.method)
    assert.equal(headers.get('mcp-name'), index === 2 ? 'notion-fetch' : null)
    assert.equal(headers.get('mcp-protocol-version'), '2026-07-28')
    assert.equal(headers.get('mcp-session-id'), null)
    assert.equal(headers.get('authorization'), 'Bearer private-access')
    assert.equal(headers.get('content-type'), 'application/json')
    assert.equal(headers.get('accept'), 'application/json, text/event-stream')
    assert.deepEqual(request.params._meta, {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'kivo', version: '0.1.0' },
    })
    if (index === 2) {
      assert.equal(request.params.name, 'notion-fetch')
      assert.deepEqual(request.params.arguments, { id: 'page' })
    }
  }
})

test('연결별 도구 스키마는 가장 짧은 페이지 유효기간이 끝나면 호출 전에 다시 확인한다', async (t) => {
  const { connect, replies, calls } = fixture(t)
  const session = await connect()
  replies.push(
    rpc(1, { ...tools, nextCursor: 'next' }),
    rpc(2, { tools: [], ttlMs: 0 }),
    rpc(3, { tools: [], ttlMs: 60_000 }),
  )
  assert.deepEqual(await session.tools(), ['notion-fetch'])
  await assert.rejects(session.call('notion-fetch', {}), problem(403))
  assert.ok(calls.slice(4).every(({ headers }) => headers.get('mcp-method') === 'tools/list'))
})

test('데이터 소스 범위 지정이 사라진 검색과 SQL·다중 소스 조회를 전송 전에 차단한다', async (t) => {
  const { connect, calls, replies } = fixture(t)
  const session = await connect()
  const search = 'notion-search'
  const query = 'notion-query-data-sources'
  const scoped = { properties: { data_source_url: { type: 'string' } } }
  const rows = { name: query, inputSchema: { properties: { data: { oneOf: [scoped] } } } }
  const data_source_url = 'collection://23d73b8d-e16a-4606-91d6-473418ff5513'
  replies.push(
    rpc(1, { tools: [rows, { name: search, inputSchema: scoped }], ttlMs: 0 }),
    rpc(2, { tools: [rows, { name: search, inputSchema: { properties: {} } }], ttlMs: 60_000 }),
  )
  await session.tools()
  assert.equal(session.supportsDataSource(search), true)
  await assert.rejects(session.call(search, { query: '', data_source_url }), problem(403))
  assert.equal(session.supportsDataSource(search), false)
  assert.equal(session.supportsDataSource(query), true)
  for (const data of [
    { mode: 'sql', data_source_url },
    { mode: 'rows', data_source_urls: [data_source_url] },
    { mode: 'rows', data_source_url, data_source_urls: [data_source_url] },
    { mode: 'rows', data_source_url: 'https://example.com' },
  ]) {
    await assert.rejects(session.call(query, { data }), problem(400))
  }
  assert.ok(calls.slice(4).every(({ headers }) => headers.get('mcp-method') === 'tools/list'))
})

test('SSE에서 나뉜 UTF-8, CRLF, 여러 data 줄과 알림을 처리하고 최종 결과를 받으면 즉시 닫는다', async (t) => {
  const { connect, replies } = fixture(t)
  const session = await connect()
  let cancelled = false
  const bytes = Buffer.from(
    [
      ': ping\r\n\r\n',
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
      'data: {"jsonrpc":"2.0",\r\ndata:"id":2,\r\n',
      'data: "result":' + JSON.stringify(content) + '}\r\n\r\n',
    ].join(''),
  )
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
    },
    cancel() {
      cancelled = true
    },
  })
  replies.push(
    rpc(1, tools),
    new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
  )
  assert.deepEqual(await session.call('notion-fetch', { id: 'page' }), content)
  assert.ok(cancelled)
})

test('잘못된 도구 헤더 스키마를 제외하고 중첩된 값은 안전한 헤더로 전송한다', async (t) => {
  const { connect, replies, calls } = fixture(t)
  const session = await connect()
  const field = (name: string) => ({ type: 'string', 'x-mcp-header': name })
  replies.push(
    rpc(1, {
      ttlMs: 60_000,
      tools: [
        { name: 'notion-fetch', inputSchema: { properties: { id: field('Bad\r\nName') } } },
        { name: 'notion-get-self', inputSchema: { properties: { a: field('A'), b: field('a') } } },
        { name: 'notion-list-pages', inputSchema: { oneOf: [{ properties: { a: field('A') } }] } },
        {
          name: 'notion-search',
          inputSchema: {
            properties: {
              filter: {
                properties: {
                  query: field('Query'),
                  limit: { type: 'integer', 'x-mcp-header': 'Limit' },
                },
              },
              unused: field('Unused'),
            },
          },
        },
      ],
    }),
    rpc(2, content),
  )
  assert.deepEqual(await session.tools(), ['notion-search'])
  const query = '검색\r\n한글'
  await session.call('notion-search', { filter: { query, limit: 3 } })
  const { headers } = calls.at(-1)!
  assert.equal(
    headers.get('mcp-param-query'),
    '=?base64?' + Buffer.from(query).toString('base64') + '?=',
  )
  assert.equal(headers.get('mcp-param-limit'), '3')
  assert.equal(headers.has('mcp-param-unused'), false)
  await assert.rejects(session.call('notion-search', { filter: { limit: 1.5 } }), problem(400))
})

const unauthorized = () => new Response('upstream', { status: 401 })
const rotated = (n: number) =>
  Response.json({ access_token: 'private-a' + n, refresh_token: 'private-r' + n })

const saved: SavedMcp = {
  clientId: 'kivo-id',
  access: grant.access_token,
  refresh: grant.refresh_token,
  refreshAt: null,
  workspaceId: grant.workspace_id,
  workspaceName: grant.workspace_name,
  botId: grant.bot_id,
}

test('로그인과 동시 401 갱신마다 저장을 기다리고 재시작 후 교체한 두 토큰을 재사용한다', async (t) => {
  const { connect, calls, replies } = fixture(t)
  const writes: SavedMcp[] = []
  const requestsAtWrite: number[] = []
  async function save(value: SavedMcp) {
    await setImmediate()
    writes.push(value)
    requestsAtWrite.push(calls.length)
  }
  const session = await connect(grant, save)
  assert.deepEqual(writes, [saved])
  replies.push(unauthorized(), unauthorized(), rotated(1), rpc(1, tools), rpc(2, tools))
  await Promise.all([session.tools(), session.tools()])
  const updated = { ...saved, access: 'private-a1', refresh: 'private-r1' }
  assert.deepEqual(writes, [saved, updated])
  assert.deepEqual(requestsAtWrite, [4, 7])

  const restored = restoreMcpSession(JSON.parse(JSON.stringify(writes[1])), save)
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
    workspaceId: 'workspace',
    workspaceName: '개발팀',
    botId: 'bot',
  })
  assert.equal(calls.length, 9)
  replies.push(unauthorized(), rotated(2), rpc(1, tools))
  await restored.tools()
  assert.equal(calls[9].headers.get('authorization'), 'Bearer private-a1')
  assert.equal(new URLSearchParams(calls[10].body).get('refresh_token'), 'private-r1')
  assert.equal(calls[11].headers.get('authorization'), 'Bearer private-a2')
  assert.deepEqual(writes[2], { ...saved, access: 'private-a2', refresh: 'private-r2' })
  assert.deepEqual(requestsAtWrite, [4, 7, 11])
})

test('복원한 갱신 시각에 토큰을 교체하고 새 갱신 토큰이 없으면 기존 값을 저장한다', async (t) => {
  const { connect, calls, replies } = fixture(t)
  let now = 10_000
  t.mock.method(Date, 'now', () => now)
  const writes: SavedMcp[] = []
  async function save(value: SavedMcp) {
    writes.push(value)
  }
  await connect({ ...grant, expires_in: 100 }, save)
  assert.equal(writes[0].refreshAt, 100_000)
  now = 100_000
  const restored = restoreMcpSession(writes[0], save)
  assert.equal(calls.length, 4)
  assert.equal(writes.length, 1)
  replies.push(Response.json({ access_token: 'private-new' }), rpc(1, tools))
  await restored.tools()
  assert.equal(calls[4].url, metadata.token_endpoint)
  assert.equal(calls[5].headers.get('authorization'), 'Bearer private-new')
  assert.deepEqual(writes[1], { ...saved, access: 'private-new' })
  replies.push(unauthorized(), rotated(2), rpc(2, tools))
  await restored.tools()
  assert.equal(new URLSearchParams(calls[7].body).get('refresh_token'), grant.refresh_token)
})

test('다른 워크스페이스의 갱신 응답은 저장하거나 후속 요청에 사용하지 않는다', async (t) => {
  const { replies, calls } = fixture(t)
  const save = t.mock.fn(async () => {})
  const restored = restoreMcpSession(saved, save)
  replies.push(unauthorized(), Response.json({ ...grant, workspace_id: 'other' }))
  await assert.rejects(restored.tools(), problem(403))
  assert.equal(calls.length, 2)
  assert.equal(save.mock.callCount(), 0)
})

test('저장 실패 시 오류 본문을 숨기고 교체된 토큰은 재교환 없이 다음 요청에서 다시 저장한다', async (t) => {
  const { connect, calls, replies } = fixture(t)
  async function fail(value: SavedMcp) {
    throw new Error(JSON.stringify(value))
  }
  await assert.rejects(connect(grant, fail), problem(500))
  let attempts = 0
  const restored = restoreMcpSession(saved, async (value) => {
    if (++attempts === 1) return fail(value)
    value.access = 'private-mutated'
  })
  replies.push(unauthorized(), rotated(1))
  await assert.rejects(restored.tools(), problem(500))
  assert.equal(calls.length, 6)
  replies.push(rpc(2, tools))
  await restored.tools()
  assert.equal(attempts, 2)
  assert.equal(calls[6].headers.get('authorization'), 'Bearer private-a1')
})

test('잘못된 저장 정보는 통신이나 저장 없이 거절하고 복원 시 필요한 필드만 복사한다', async (t) => {
  const { calls, replies } = fixture(t)
  const save = t.mock.fn(async () => {})
  for (const value of [
    null,
    [],
    {},
    { ...saved, clientId: '' },
    { ...saved, access: 'private-access\r\nupstream' },
    { ...saved, refresh: [] },
    { ...saved, workspaceId: null },
    { ...saved, workspaceName: 0 },
    { ...saved, botId: ' ' },
    ...[undefined, '0', -1, 0.5, NaN, Infinity].map((refreshAt) => ({ ...saved, refreshAt })),
  ]) {
    assert.throws(() => restoreMcpSession(value, save), problem(403))
  }
  const value = {
    clientId: 'kivo-id',
    access: grant.access_token,
    refreshAt: null,
    extra: 'private-data',
  }
  const restored = restoreMcpSession(value, save)
  value.access = 'private-mutated'
  assert.equal(JSON.stringify(restored), '{}')
  assert.equal(calls.length, 0)
  replies.push(rpc(1, tools))
  await restored.tools()
  assert.equal(calls[0].headers.get('authorization'), 'Bearer private-access')
  assert.equal(save.mock.callCount(), 0)
})

test('동시 401과 늦게 도착한 401 모두 한 번만 갱신하고 이후에는 교체된 갱신 토큰을 쓴다', async (t) => {
  const { connect, replies, calls } = fixture(t)
  const session = await connect()
  let resolve!: (response: Response) => void
  const late = new Promise<Response>((done) => {
    resolve = done
  })
  replies.push(
    unauthorized(),
    unauthorized(),
    late,
    rotated(1),
    rpc(1, tools),
    rpc(2, tools),
    rpc(3, tools),
  )
  const first = session.tools()
  const second = session.tools()
  const third = session.tools()
  await Promise.all([first, second])
  resolve(unauthorized())
  await third
  replies.push(unauthorized(), rotated(2), rpc(4, content))
  assert.deepEqual(await session.call('notion-fetch', {}), content)
  assert.equal(session.workspaceName, '개발팀')
  const exchanges = calls.slice(4).filter(({ url }) => url === metadata.token_endpoint)
  assert.deepEqual(
    exchanges.map(({ body }) => Object.fromEntries(new URLSearchParams(body))),
    ['private-refresh', 'private-r1'].map((refresh_token) => ({
      client_id: 'kivo-id',
      resource,
      grant_type: 'refresh_token',
      refresh_token,
    })),
  )
  assert.deepEqual(
    calls
      .slice(4)
      .filter(({ url }) => url === resource)
      .map(({ headers }) => headers.get('authorization')),
    [
      ...Array(3).fill('Bearer private-access'),
      ...Array(4).fill('Bearer private-a1'),
      'Bearer private-a2',
    ],
  )
})

test('세션별로 만료 전에 갱신하며 invalid_grant 이후에는 인증 정보와 갱신 시도를 폐기한다', async (t) => {
  const { connect, client, replies, calls } = fixture(t)
  let now = 10_000
  t.mock.method(Date, 'now', () => now)
  const session = await connect({ ...grant, expires_in: 3600 })
  replies.push(Response.json({ access_token: 'private-other', workspace_name: null }))
  const other = await (await client.authorize(redirect, 'other')).finish('private-other-code')
  assert.equal(other.workspaceName, undefined)
  assert.equal(other.workspaceId, undefined)
  now += 3_500_000
  replies.push(rotated(1), rpc(1, tools), rpc(2, tools))
  await Promise.all([session.tools(), session.tools()])
  assert.equal(calls[5].url, metadata.token_endpoint)
  assert.equal(calls[6].headers.get('authorization'), 'Bearer private-a1')
  replies.push(
    unauthorized(),
    Response.json({ error: 'invalid_grant', error_description: 'upstream' }, { status: 400 }),
  )
  await assert.rejects(session.tools(), problem(403))
  const count = calls.length
  await assert.rejects(session.tools(), problem(403))
  await assert.rejects(session.call('notion-fetch', {}), problem(403))
  assert.equal(calls.length, count)
  replies.push(rpc(1, tools))
  assert.deepEqual(await other.tools(), ['notion-fetch'])
  assert.equal(calls.at(-1)?.headers.get('authorization'), 'Bearer private-other')
})

test('갱신 후에도 401이면 추가 시도 없이 KIVO 로그인 오류와 구분한다', async (t) => {
  const { connect, replies, calls } = fixture(t)
  const session = await connect()
  replies.push(unauthorized(), rotated(1), unauthorized())
  await assert.rejects(session.tools(), problem(403))
  assert.equal(calls.length, 7)
})

test('외부 오류, 잘못된 JSON-RPC, 중복 커서, 응답 크기와 타임아웃을 본문 없이 처리한다', async (t) => {
  const { connect, replies } = fixture(t)
  const session = await connect()
  const events = { 'Content-Type': 'text/event-stream' }
  for (const [failure, status] of [
    [new Error('private-access'), 502],
    [new DOMException('private-access', 'TimeoutError'), 504],
    [new Response('upstream', { status: 429 }), 429],
    [new Response('upstream', { status: 403 }), 403],
    [new Response('upstream', { headers: { 'Content-Type': 'application/json' } }), 502],
    [rpc(999, tools), 502],
    [Response.json({ jsonrpc: '2.0', id: 7, error: { message: 'upstream' } }), 502],
    [
      new Response('data: {"jsonrpc":"2.0","method":"notifications/message"}\n\n', { headers: events }),
      502,
    ],
    [new Response('data: upstream\n\n', { headers: events }), 502],
    [rpc(10, { ...tools, extra: 'x'.repeat(8 * 1024 * 1024) }), 502],
    [new Response(':' + 'x'.repeat(8 * 1024 * 1024), { headers: events }), 502],
  ] as const) {
    replies.push(failure)
    await assert.rejects(session.tools(), problem(status))
  }
  const page = { ...tools, nextCursor: 'upstream' }
  replies.push(rpc(12, page), rpc(13, page))
  await assert.rejects(session.tools(), problem(502))
  replies.push(rpc(14, tools), rpc(15, { isError: true, content: [{ type: 'text', text: 'upstream' }] }))
  await session.tools()
  await assert.rejects(session.call('notion-fetch', {}), problem(502))
})

test('토큰 응답의 크기와 인증 방식을 검증하고 잘못된 자격증명을 MCP로 보내지 않는다', async (t) => {
  const { registration, replies, client, calls } = fixture(t)
  registration()
  for (const token of [
    { access_token: 'private-access\r\nupstream' },
    { ...grant, token_type: 'Basic' },
    { ...grant, refresh_token: [] },
    { ...grant, expires_in: -1 },
    { ...grant, expires_in: Number.MAX_SAFE_INTEGER },
    { ...grant, extra: 'x'.repeat(65536) },
  ]) {
    const pending = await client.authorize(redirect, 'state')
    replies.push(Response.json(token))
    await assert.rejects(pending.finish('private-code'), problem(502))
  }
  assert.ok(!calls.some(({ url }) => url === resource))
})
