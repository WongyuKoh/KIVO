import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { parseNotionBlocks } from '../src/notionBlocks.ts'

const url = 'https://app.notion.com/p/a03b438f-6775-4e01-9316-fb0c47032520'
const alias = url + '#section'
const source = 'collection://e08b16e1-c4dd-44e9-8f6f-21aa3ae9adf3'
const markdown = (text: string) => ({ type: 'markdown', text })

test('열 비율과 본문의 순서를 유지하고 별칭, 멘션, 인라인 데이터베이스를 구분한다', () => {
  const body = `<b>문장</b>
<columns>

<column ratio="25">
## About

---

<page url="${url}" icon="🧑‍💻">
소개 &amp; 안내
</page>
<unknown url="${alias}" alt="alias" />
<p>
<mention url="${url}" type="database">회의 목록</mention>
</p>
<p />
</column>

<column ratio="25">
## Resource
---
<callout icon="💡" color="yellow_bg">
<unknown alt="alias" url="${alias}" />
<p>
<mention url="${url}">문서</mention>
</p>
</callout>
</column>

<column ratio="50">
## Meeting

---
<database url="${url}" data-source-url="${source}" inline="true" icon="/icons/meeting_grey.svg">
회의
</database>
</column>
</columns>
끝`
  assert.deepEqual(parseNotionBlocks(body), [
    markdown('**문장**'),
    {
      type: 'columns',
      columns: [
        {
          ratio: 25,
          blocks: [
            markdown('## About\n\n---'),
            { type: 'page', url, title: '소개 & 안내', icon: '🧑‍💻' },
            { type: 'alias', url: alias, title: '' },
            { type: 'page', url, title: '회의 목록', external: true },
          ],
        },
        {
          ratio: 25,
          blocks: [
            markdown('## Resource\n---'),
            {
              type: 'callout',
              icon: '💡',
              color: 'yellow_bg',
              blocks: [
                { type: 'alias', url: alias, title: '' },
                { type: 'page', url, title: '문서' },
              ],
            },
          ],
        },
        {
          ratio: 50,
          blocks: [
            markdown('## Meeting\n\n---'),
            { type: 'database', url, title: '회의', source, icon: '/icons/meeting_grey.svg' },
          ],
        },
      ],
    },
    markdown('끝'),
  ])
})

test('제목이 없는 데이터베이스, 비어 있는 열과 중첩된 열도 유지한다', () => {
  const body = `<callout><columns><column><database url='${url}' inline='true'></database></column><column>
<columns><column ratio="30">첫째</column><column/><column ratio="-1">셋째</column></columns>
</column></columns></callout>`
  assert.deepEqual(parseNotionBlocks(body), [
    {
      type: 'callout',
      blocks: [
        {
          type: 'columns',
          columns: [
            { ratio: 50, blocks: [{ type: 'database', url, title: '' }] },
            {
              ratio: 50,
              blocks: [
                {
                  type: 'columns',
                  columns: [
                    { ratio: 30, blocks: [markdown('첫째')] },
                    { ratio: 35, blocks: [] },
                    { ratio: 35, blocks: [markdown('셋째')] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ])
})

test('강조, 줄바꿈, 문단, 목록 안의 멘션을 마크다운으로 옮긴다', () => {
  const body = `<p>한 <b>문장</b>과 <i>기울임</i><br/>다음 줄</p>
<ul><li><strong>첫째</strong></li><li>참고 <mention url="${url}" type="database">문서</mention></li></ul>
<ol>
<li>항목 <s>취소</s></li>
<li><em>둘째</em></li>
</ol>`
  const [block] = parseNotionBlocks(body)
  assert.ok(block.type === 'markdown')
  assert.deepEqual(block.text.split(/\n{2,}/), [
    '한 **문장**과 *기울임*  \n다음 줄',
    '- **첫째**\n- 참고 [문서](' + url + ')',
    '1. 항목 ~~취소~~\n2. *둘째*',
  ])
})

test('같은 줄의 강조와 멘션 사이 공백을 유지하고 단독 멘션만 분리한다', () => {
  const mention = `<mention url="${url}">바로 가기</mention>`
  const body = `<p><b>왼쪽 </b>${mention}</p><p>${mention} <i>오른쪽</i></p>
<p><b>앞</b> ${mention}</p>
${mention}  \n뒤`
  assert.deepEqual(parseNotionBlocks(body), [
    markdown(
      `**왼쪽** [바로 가기](${url})\n\n[바로 가기](${url}) *오른쪽*\n\n**앞** [바로 가기](${url})`,
    ),
    { type: 'page', url, title: '바로 가기' },
    markdown('뒤'),
  ])
})

test('일반 Markdown, 코드 펜스와 수식 안의 태그를 그대로 보존한다', () => {
  const body = [
    '    들여쓰기  ',
    '',
    '## A < B > C',
    'x<b && y>z, a<i + j>k',
    '',
    '| 이름 | 값 |',
    '| --- | --- |',
    '| ``<b>`코드`</b>`` | $<i>x</i>$ |',
    '$$<page>수식</page>$$',
    '$$',
    '\\text{<callout>수식</callout>}',
    '$$',
    '~~~html',
    '<column><b>코드</b></column>',
    '~~~',
    '> ```html',
    '> <b>인용한 코드</b>',
    '> ```',
    '````md',
    '```',
    '<page url="' + url + '">코드</page>',
    '````',
    '<https://example.org> [링크](https://example.org) <user@example.org>  ',
  ].join('\r\n')
  assert.deepEqual(parseNotionBlocks(body), [markdown(body)])
  assert.deepEqual(parseNotionBlocks('<callout>\r\n' + body + '\r\n</callout>'), [
    { type: 'callout', blocks: [markdown(body)] },
  ])
  assert.deepEqual(parseNotionBlocks('  \n\n'), [])
})

test('허용한 Notion HTTPS 주소만 링크로 만들고 외부 아이콘과 잘못된 원본은 버린다', () => {
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,bad',
    'http://notion.so/1',
    '//notion.com/1',
    'https://notion.com.evil.test/1',
    'https://evilnotion.so/1',
    'https://notion.so@evil.test/1',
    'https://@notion.com/1',
    'https:///notion.com/1',
    'https://user:notion@notion.com/1',
    'https://app.notion.com:8123/1',
    'https://app.notion.com\\@evil.test/1',
  ]) {
    const body = `<page url="${bad}">안내</page>와 <mention url="${bad}">참조</mention>
<database url="${bad}">목록</database><unknown url="${bad}" alt="alias"/>`
    assert.deepEqual(parseNotionBlocks(body), [markdown('안내와 참조\n목록')], bad)
  }
  for (const good of ['https://notion.so/1', 'https://notion.com/1', 'https://a.b.notion.so/1']) {
    const body = `<database url="${good}" icon="https://evil.test/icon" data-source-url="data:bad">목록</database>`
    assert.deepEqual(parseNotionBlocks(body), [{ type: 'database', url: good, title: '목록' }])
  }
  assert.deepEqual(parseNotionBlocks(`<unknown url="${url}" alt="embed"/>`), [])
  assert.deepEqual(
    parseNotionBlocks('<callout color="url(evil)" icon="/icons/../bad.svg">내용</callout>'),
    [{ type: 'callout', blocks: [markdown('내용')] }],
  )
})

test('멘션의 괄호와 제목으로 새 마크다운 링크를 삽입할 수 없다', () => {
  const body = `앞 <mention url="${url}?a=(1)&amp;b=2">A](https://evil.test)[B</mention> 뒤`
  assert.deepEqual(parseNotionBlocks(body), [
    markdown('앞 [A\\](https://evil.test)\\[B](' + url + '?a=%281%29&b=2) 뒤'),
  ])
  assert.deepEqual(parseNotionBlocks(`알림!<mention url="${url}">자세히</mention>`), [
    markdown(`알림! [자세히](${url})`),
  ])
})

test('실행 가능한 HTML과 속성을 버리고 그 옆의 본문은 유지한다', () => {
  const body = `<script><page url="${url}">가짜</page></script>안내
<img src="x" onerror="alert(1)"/><a href="javascript:bad">라벨</a>
<style>body {display:none}</style><iframe src="https://evil.test"></iframe>끝`
  assert.deepEqual(parseNotionBlocks(body), [markdown('안내\n라벨\n끝')])
})

test('잘못된 열, 잘린 태그와 과도한 중첩에서도 주변 내용을 버리지 않는다', () => {
  const body = `도입<columns>시작<column>열</column>끝</columns>이후<page url="${url}">미완성`
  const [block] = parseNotionBlocks(body)
  assert.ok(block.type === 'markdown')
  assert.equal(block.text.replaceAll('\n', ''), '도입시작열끝이후미완성')
  const deep = '<callout>'.repeat(5000) + '내용' + '</callout>'.repeat(5000)
  assert.deepEqual(parseNotionBlocks(deep), [markdown(deep)])
  const unclosed = '도입\n```html\n<callout>예제</callout>'
  assert.deepEqual(parseNotionBlocks(unclosed), [markdown(unclosed)])
})

test('Notion v2 제목·코드·색상·밑줄·날짜·멘션을 안전한 Markdown과 인라인 표식으로 옮긴다', () => {
  const body = `<h3>공지 <code><hr></code> <mention-user url="user://abc">홍길동</mention-user></h3>
<p><span color="red"><u>중요</u></span> <date start="2026-11-17" start-time="09:30" /> <span discussion-urls="discussion://private">검토</span></p>`
  const [block] = parseNotionBlocks(body)
  assert.ok(block.type === 'markdown')
  assert.match(block.text, /^### 공지 `<hr>`/m)
  assert.ok(block.text.includes('\uE000m=1\uE001홍길동\uE002'))
  assert.ok(block.text.includes('\uE000c=red;u=1\uE001중요\uE002'))
  assert.ok(block.text.includes('2026년 11월 17일 09:30'))
  assert.ok(block.text.includes('검토'))
  assert.doesNotMatch(block.text, /<\/?(?:code|span|u|date|mention-user)\b|discussion:\/\//)
})

test('Notion 토글·탭·스타일 표·목차·수식·미디어·미리보기와 비공개 동기화 블록을 구분한다', () => {
  const body = `<toggle heading="h2">자세히 보기

  - 첫째
  - 둘째</toggle>
<tabs><tab icon="💡">첫 탭

내용 하나</tab><tab>둘째 탭

내용 둘</tab></tabs>
<table fit-page-width="true" header-row="true"><colgroup><col width="120"/><col color="blue_bg"/></colgroup><tr color="gray_bg"><th>이름</th><td color="red">값</td></tr></table>
<table-of-contents color="gray" />
<equation>x + y = z</equation>
<image source="notion-file-block://opaque" />
<video source="https://example.com/a.mp4">설명</video>
<link-preview url="https://app.notion.com/p/x" source="https://example.com/docs" />
<synced-block-reference url="https://app.notion.com/p/y" notice="private"></synced-block-reference>
<quote color="purple_bg">인용</quote>`
  const blocks = parseNotionBlocks(body)
  const toggle = blocks.find((block) => block.type === 'toggle')
  assert.ok(toggle?.type === 'toggle')
  assert.equal(toggle.heading, 'h2')
  assert.equal(toggle.title, '자세히 보기')
  assert.equal(toggle.blocks[0]?.type, 'markdown')
  const tabs = blocks.find((block) => block.type === 'tabs')
  assert.ok(tabs?.type === 'tabs')
  assert.deepEqual(
    tabs.tabs.map((tab) => [tab.icon, tab.title]),
    [
      ['💡', '첫 탭'],
      [undefined, '둘째 탭'],
    ],
  )
  assert.deepEqual(
    blocks.find((block) => block.type === 'table'),
    {
      type: 'table',
      fitPageWidth: true,
      headerRow: true,
      headerColumn: false,
      columns: [{ width: 120 }, { color: 'blue_bg' }],
      rows: [
        {
          color: 'gray_bg',
          cells: [
            { header: true, text: '이름' },
            { header: false, color: 'red', text: '값' },
          ],
        },
      ],
    },
  )
  assert.deepEqual(
    blocks.find((block) => block.type === 'toc'),
    { type: 'toc', color: 'gray' },
  )
  assert.ok(blocks.some((block) => block.type === 'markdown' && block.text === '$$\nx + y = z\n$$'))
  assert.deepEqual(
    blocks.find((block) => block.type === 'media' && block.kind === 'image'),
    {
      type: 'media',
      kind: 'image',
      source: 'notion-file-block://opaque',
      caption: '',
    },
  )
  assert.deepEqual(
    blocks.find((block) => block.type === 'media' && block.kind === 'video'),
    {
      type: 'media',
      kind: 'video',
      source: 'https://example.com/a.mp4',
      caption: '설명',
    },
  )
  assert.deepEqual(
    blocks.find((block) => block.type === 'bookmark'),
    {
      type: 'bookmark',
      url: 'https://example.com/docs',
      label: 'example.com',
    },
  )
  assert.deepEqual(
    blocks.find((block) => block.type === 'unavailable'),
    { type: 'unavailable', reason: 'synced' },
  )
  assert.deepEqual(
    blocks.find((block) => block.type === 'quote'),
    {
      type: 'quote',
      color: 'purple_bg',
      blocks: [markdown('인용')],
    },
  )
})
