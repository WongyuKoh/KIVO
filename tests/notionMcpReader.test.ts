import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readNotionWorkspace } from '../server/notionMcpReader.ts'
import { AppError } from '../shared/model.ts'

const workspaceId = '477fa9db-bce5-436b-868c-b950ecb5aafd'
const botId = 'fee11c62-a8dd-4398-8c31-ea5b6c48fd61'
const pageId = '23d73b8d-e16a-4606-91d6-473418ff5513'
const compact = pageId.replaceAll('-', '').toUpperCase()
const url = 'https://www.notion.so/team/abc-' + compact
const secondId = 'ef401949-e418-499f-ab90-832908250f0d'
const identity = { workspaceId, workspaceName: ' 팀 문서 ', botId }
const tools = ['notion-get-self', 'notion-list-pages', 'notion-search', 'notion-fetch']

function fixture(names = tools) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const replies: unknown[] = []
  const session = {
    tools: async () => names,
    supportsDataSource: (name: string) => names.includes(name),
    async call(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      const reply = replies.shift()
      if (reply instanceof Error) throw reply
      return reply
    },
  }
  return { session, calls, replies }
}

function text(value: unknown, suffix = '') {
  return { content: [{ type: 'text', text: JSON.stringify(value) + suffix }] }
}

function status(code: number) {
  return (error: unknown) => {
    assert.ok(error instanceof AppError)
    assert.equal(error.status, code)
    assert.doesNotMatch(error.message, /private-|upstream-detail/)
    return true
  }
}

test('OAuth 정보가 있으면 추가 호출 없이 봇과 워크스페이스를 구분하고 네 목록을 제공한다', async () => {
  const { session, calls } = fixture()
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  assert.equal(workspace.bot, botId)
  assert.equal(workspace.name, '팀 문서')
  assert.deepEqual(workspace.sections, ['recent', 'favorites', 'shared', 'private'])
  assert.deepEqual(calls, [])
})

test('연결 정보가 빠지면 get-self의 워크스페이스만 사용하고 계정 정보는 돌려주지 않는다', async () => {
  const { session, calls, replies } = fixture()
  replies.push(
    text({
      workspace: { id: workspaceId, name: '개발팀' },
      user: { id: botId, type: 'person', name: 'private-name', email: 'private-email' },
    }),
  )
  const workspace = await readNotionWorkspace(session)
  assert.equal(workspace.name, '개발팀')
  assert.equal(workspace.bot, workspaceId)
  assert.doesNotMatch(JSON.stringify(workspace), /private-/)
  assert.deepEqual(calls, [{ name: 'notion-get-self', args: {} }])
})

test('로그인 정보와 연결된 워크스페이스가 다르거나 식별할 수 없으면 등록하지 않는다', async () => {
  const { session, replies } = fixture()
  replies.push(
    text({ workspace: { id: secondId, name: '다른 워크스페이스' } }),
    text({ user: { id: botId, type: 'person', name: 'private-name' } }),
  )
  await assert.rejects(readNotionWorkspace({ ...session, workspaceId }), status(502))
  await assert.rejects(readNotionWorkspace(session), status(502))
})

test('목록은 URL에만 있는 ID와 이모지를 읽고 빈 묶음 뒤에도 커서를 그대로 전달한다', async () => {
  const { session, calls, replies } = fixture()
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  const cursor = 'a+b/==?x=1&next=2'
  replies.push(text({ results: [], nextCursor: cursor }), {
    structuredContent: {
      pages: [
        { type: 'page', title: ' 일정 ', url: url + '?token=private-token#block', icon: '🧑‍💻' },
        {
          type: 'page',
          url: 'https://app.notion.com/p/' + secondId,
          icon: { type: 'emoji', emoji: '🇰🇷' },
        },
        { type: 'database', url },
        { type: 'page', id: pageId, in_trash: true },
        { type: 'page', url: 'https://notion.so.evil.example/' + compact },
      ],
    },
  })
  assert.deepEqual(await workspace.pages(undefined), { pages: [], nextCursor: cursor })
  assert.deepEqual(await workspace.pages(cursor), {
    pages: [
      { id: pageId, title: '일정', url, icon: '🧑‍💻' },
      { id: secondId, title: '제목 없음', url: 'https://app.notion.com/p/' + secondId, icon: '🇰🇷' },
    ],
    nextCursor: null,
  })
  assert.deepEqual(calls, [
    { name: 'notion-list-pages', args: { source: 'recent' } },
    { name: 'notion-list-pages', args: { source: 'recent', cursor } },
  ])
})

test('섹션을 선택하고 외부 아이콘, 여러 글자, 숫자와 신뢰할 수 없는 주소를 걸러낸다', async () => {
  const { session, calls, replies } = fixture()
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  for (const source of ['favorites', 'shared', 'private']) {
    replies.push(
      text({
        items: [
          {
            id: compact,
            icon: { type: 'external', external: { url: 'private-icon' } },
            url: 'javascript:alert(1)',
          },
          {
            id: secondId,
            icon: '🚀 private-text',
            url: 'https://private-user@www.notion.so/' + secondId,
          },
          { id: workspaceId, icon: '9' },
        ],
      }),
    )
    const batch = await workspace.pages(undefined, ' ', source)
    assert.deepEqual(
      batch.pages,
      [pageId, secondId, workspaceId].map((id) => ({
        id,
        title: '제목 없음',
        url: 'https://app.notion.com/p/' + id,
      })),
    )
    assert.deepEqual(calls.at(-1), { name: 'notion-list-pages', args: { source } })
  }
})

test('검색은 섹션과 무관하게 Notion 검색만 호출하고 안내 문구와 외부 자료를 제외한다', async () => {
  const { session, calls, replies } = fixture([
    ...tools,
    'notion-connector-search',
    'notion-update-page',
  ])
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  replies.push(
    text(
      {
        type: 'workspace_search',
        results: [
          { id: compact, type: 'page', url, title: '로드맵', highlight: 'private-highlight' },
          { id: secondId, type: 'database' },
          { id: botId, type: 'connector', title: 'private-document' },
        ],
      },
      '\nConnected sources were not searched.',
    ),
  )
  assert.deepEqual(await workspace.pages(undefined, ' 로드맵 ', 'favorites'), {
    pages: [{ id: pageId, url, title: '로드맵' }],
    nextCursor: null,
  })
  assert.deepEqual(calls, [{ name: 'notion-search', args: { query: '로드맵', page_size: 50 } }])
})

test('목록이 없으면 search와 fetch 별칭으로 연결 정보와 최근 편집 목록, 검색 결과를 읽는다', async () => {
  const { session, calls, replies } = fixture(['search', 'fetch'])
  replies.push(
    text({ self: { workspace: { id: workspaceId, name: '' } } }),
    text({ results: [], notices: ['private-notice'] }),
    { structuredContent: { results: [{ id: pageId, title: '기획', url }] }, ...text({ results: [] }) },
  )
  const workspace = await readNotionWorkspace(session)
  assert.equal(workspace.name, 'Notion')
  assert.deepEqual(workspace.sections, [])
  assert.deepEqual(await workspace.pages(undefined), { pages: [], nextCursor: null })
  assert.deepEqual((await workspace.pages(undefined, '기획')).pages, [
    { id: pageId, title: '기획', url },
  ])
  assert.deepEqual(calls, [
    { name: 'fetch', args: { id: 'self' } },
    { name: 'search', args: { query: '', page_size: 50, sort: 'last_edited' } },
    { name: 'search', args: { query: '기획', page_size: 50 } },
  ])
})

test('본문에서 상위 경로와 속성을 분리하고 들여쓰기와 일부만 불러온 상태를 보존한다', async () => {
  const { session, calls, replies } = fixture()
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  const markdown = '    들여쓰기\n## 기획\n`</content>`\n본문  '
  replies.push(
    text({
      metadata: { type: 'page' },
      text: [
        'Here is the result:',
        '<page>',
        '<ancestor-path>private-path</ancestor-path>',
        '<properties>{"title":"<content> private-title"}</properties>',
        '<content>',
        markdown,
        '</content>',
        '</page>',
      ].join('\n'),
      unknown_block_count: 1,
    }),
    { structuredContent: { markdown: '# 일부', truncated: true } },
    text({ text: '일반 본문 `<content>`', metadata: { type: 'page', unknown_block_ids: [secondId] } }),
    text({ text: '<page>\n<blank-page/>\n</page>' }),
    { content: [{ type: 'text', text: '<page><content>원문</content></page>' }] },
  )
  assert.deepEqual(await workspace.markdown(compact), { markdown, truncated: true })
  assert.deepEqual(await workspace.markdown(pageId), { markdown: '# 일부', truncated: true })
  assert.deepEqual(await workspace.markdown(pageId), {
    markdown: '일반 본문 `<content>`',
    truncated: true,
  })
  assert.deepEqual(await workspace.markdown(pageId), { markdown: '', truncated: false })
  assert.deepEqual(await workspace.markdown(pageId), { markdown: '원문', truncated: false })
  assert.deepEqual(calls, Array(5).fill({ name: 'notion-fetch', args: { id: pageId } }))
})

test('임의 도구, 잘못된 ID와 커서, 검색 페이지 이동을 호출 전에 거절한다', async () => {
  const { session, calls } = fixture()
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  for (const invalid of ['self', 'memory', url, '../users', pageId + '?x', {}, null]) {
    await assert.rejects(workspace.markdown(invalid), status(400))
  }
  for (const invalid of ['', 'x'.repeat(8193), [], 1, null]) {
    await assert.rejects(workspace.pages(invalid), status(400))
  }
  await assert.rejects(workspace.pages(undefined, '', 'notion-update-page'), status(400))
  await assert.rejects(workspace.pages('cursor', '기획'), status(400))
  assert.deepEqual(calls, [])
})

test('도구가 빠진 연결은 지원 범위에 맞는 오류만 반환한다', async () => {
  const { session, calls } = fixture(['notion-list-pages', 'notion-fetch'])
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  assert.equal(workspace.search, false)
  assert.equal(workspace.database, undefined)
  await assert.rejects(workspace.pages(undefined, '기획'), status(403))
  assert.deepEqual(calls, [])
  for (const names of [['notion-fetch'], ['notion-search'], ['notion-update-page']]) {
    await assert.rejects(readNotionWorkspace({ ...fixture(names).session, ...identity }), status(403))
  }
})

test('데이터 소스 하나의 행에서 회의 제목, 날짜와 장소를 읽고 다른 속성과 범위 밖 페이지를 제외한다', async () => {
  const { session, calls, replies } = fixture([...tools, 'notion-query-data-sources'])
  const { database } = await readNotionWorkspace({ ...session, ...identity })
  assert.ok(database)
  for (const bad of ['self', 'collection://' + botId, url, '../users', pageId + '?x', {}, null]) {
    await assert.rejects(database(bad), status(400))
  }
  const data_source_url = 'collection://' + botId
  const updated = '2026-12-19T12:34:00Z'
  replies.push(
    text({
      results: [
        {
          url: url + '?token=private-token',
          Meeting: ' 회의록 <mention-date start="2026-12-18" startTime="10:00"/>',
          Date: { start: '2026-12-01' },
          장소: ['서울', 'private-other'],
          last_edited_time: updated,
          icon: { type: 'emoji', emoji: '📆' },
          parent_data_source_url: data_source_url,
          secret: 'private-token',
        },
        {
          id: secondId,
          이름: '기획',
          'date:날짜:start': '2026-12-20',
          Location: { name: '온라인' },
          icon: 'private-url',
          url: 'https://evil.example/',
          page_last_edited_at: 'private-time',
        },
        { url, title: 'private-page', parent: { data_source_id: secondId } },
        { url, title: 'private-page', data_source_url: 'collection://' + secondId },
        { url, type: 'database' },
        { url, archived: true },
        { url: 'https://notion.so.evil.example/' + compact, title: 'private-page' },
      ],
      has_more: true,
      next_cursor: 'private-token',
    }),
  )
  assert.deepEqual(await database(botId.replaceAll('-', '').toUpperCase()), {
    pages: [
      { id: pageId, title: '회의록', url, date: '2026-12-18', tag: '서울', icon: '📆', updated },
      {
        id: secondId,
        title: '기획',
        url: 'https://app.notion.com/p/' + secondId,
        date: '2026-12-20',
        tag: '온라인',
      },
    ],
    nextCursor: null,
  })
  assert.deepEqual(calls, [
    { name: 'notion-query-data-sources', args: { data: { mode: 'rows', data_source_url, limit: 15 } } },
  ])
})

test('행 도구가 없으면 범위를 지정한 일반 검색만 허용하고 범위 제한이 해제된 응답은 거절한다', async () => {
  const { session, calls, replies } = fixture([...tools, 'notion-ai-search', 'notion-connector-search'])
  const { database } = await readNotionWorkspace({ ...session, ...identity })
  assert.ok(database)
  replies.push(
    text({
      type: 'workspace_search',
      notices: ['sort'],
      results: [
        { type: 'page', title: '일정', url, highlight: 'private-highlight' },
        { type: 'connector', url },
        { type: 'page', url, parent_data_source_url: 'collection://' + secondId },
      ],
    }),
    text({ type: 'ai_search', results: [] }),
    text({ results: [], notices: [{ dropped: ['data_source_url'] }] }),
    text({ results: [], data_source_url: 'collection://' + secondId }),
    text({ results: 'private-info' }),
  )
  assert.deepEqual(await database(botId), {
    pages: [{ id: pageId, title: '일정', url }],
    nextCursor: null,
  })
  for (let i = 0; i < 4; i++) await assert.rejects(database(botId), status(502))
  assert.deepEqual(
    calls,
    Array(5).fill({
      name: 'notion-search',
      args: {
        data_source_url: 'collection://' + botId,
        query: '',
        sort: 'last_edited',
        page_size: 15,
        max_highlight_length: 0,
      },
    }),
  )
})

test('권한 오류, 요청 제한, 잘못된 행 응답에는 검색을 재시도하지 않고 행 수를 제한한다', async () => {
  const { session, calls, replies } = fixture([...tools, 'notion-query-data-sources'])
  const { database } = await readNotionWorkspace({ ...session, ...identity })
  assert.ok(database)
  replies.push(
    new AppError(403, '연결이 만료되었습니다.'),
    new AppError(429, '잠시 후 다시 시도하세요.'),
    { isError: true, ...text({ message: 'private-error' }) },
    text({ error: { code: 'restricted_resource', message: 'private-detail' } }),
    text({
      results: Array.from({ length: 30 }, (_, i) => ({
        id: i.toString().padStart(32, '0'),
        title: String(i),
      })),
    }),
  )
  for (const code of [403, 429, 502, 502]) await assert.rejects(database(botId), status(code))
  assert.equal((await database(botId)).pages.length, 15)
  assert.ok(calls.every(({ name }) => name === 'notion-query-data-sources'))
})

test('본문 응답에 명시한 이모지와 Notion 갤러리 표지만 전달하고 이미지 주소에 요청하지 않는다', async () => {
  const { session, calls, replies } = fixture()
  const { markdown } = await readNotionWorkspace({ ...session, ...identity })
  const cover = 'https://www.notion.so/images/page-cover/gradients_1.png'
  const body = { markdown: '본문', truncated: false }
  const external = (url: string) => ({ type: 'external', external: { url } })
  replies.push(text({ ...body, icon: { type: 'emoji', emoji: '🎉' }, cover: external(cover) }))
  assert.deepEqual(await markdown(pageId), { ...body, icon: '🎉', cover })
  for (const unsafe of [
    cover + '?token=private-token',
    'https://example.org/cover.png',
    'javascript:alert(1)',
  ]) {
    replies.push(text({ ...body, icon: external(unsafe), cover: external(unsafe) }))
    assert.deepEqual(await markdown(pageId), body)
  }
  assert.deepEqual(calls, Array(4).fill({ name: 'notion-fetch', args: { id: pageId } }))
})

test('전송·도구 오류와 비정상 응답은 세부 정보를 숨기고 반복 커서를 차단한다', async () => {
  const { session, replies } = fixture()
  const workspace = await readNotionWorkspace({ ...session, ...identity })
  replies.push(
    new Error('private-token'),
    { isError: true, ...text({ text: 'private-token' }) },
    { structuredContent: { object: 'error', text: 'upstream-detail' } },
    { content: [{ type: 'text', text: '{"private-token"' }] },
    text({ text: '<page><properties>private-properties</properties><content>upstream-detail' }),
    text({ metadata: { type: 'connector' }, text: 'private-document' }),
    new AppError(403, 'Notion에 다시 연결해 주세요.'),
    text({ pages: [], nextCursor: 'cursor' }),
    text({ results: [], nextCursor: 123 }),
  )
  for (const code of [502, 502, 502, 502, 502, 404, 403]) {
    await assert.rejects(workspace.markdown(pageId), status(code))
  }
  await assert.rejects(workspace.pages('cursor'), status(502))
  await assert.rejects(workspace.pages(undefined), status(502))
  await assert.rejects(
    readNotionWorkspace({
      ...session,
      tools: async () => {
        throw new Error('private-token')
      },
    }),
    status(502),
  )
})
