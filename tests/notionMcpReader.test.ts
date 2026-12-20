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
  await assert.rejects(workspace.pages(undefined, '기획'), status(403))
  assert.deepEqual(calls, [])
  for (const names of [['notion-fetch'], ['notion-search'], ['notion-update-page']]) {
    await assert.rejects(readNotionWorkspace({ ...fixture(names).session, ...identity }), status(403))
  }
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
