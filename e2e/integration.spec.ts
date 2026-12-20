import { test, expect, type Page } from '@playwright/test'
import type { Server } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app'
import { Vault } from '../server/vault'

let root: string, app: Server, url: string
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function sidebar(page: Page) {
  await expect(page.locator('.app')).toBeVisible()
  if (!(await page.locator('.vault').isVisible())) await button(page, '사이드바 열기').click()
}
process.env.KIVO_CODEX_ENABLED = 'false'
const raw =
  '## 오늘\n\n문장 **강조** [이동](https://example.com) [[노트|별칭]] $x^2$\n\n$$\n\\frac{a}{b} = 1\n$$\n\n```js\nconst a = `z`;\n```\n\n- [ ] 할 일\n\n| A | B |\n|---|---|\n|1|two|\n\n마지막'
test.beforeEach(async ({ page }) => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'kivo-integration-')))
  const base = join(root, 'vault')
  await mkdir(base)
  await mkdir(join(root, 'docs'))
  await writeFile(join(base, '가이드.md'), raw)
  await writeFile(join(root, 'docs', '회의록.md'), '원본')
  const picker = async () => ({ vault: new Vault(join(root, 'docs')), name: 'docs' })
  app = createApp(new Vault(base), '', false, '내 문서함', picker, join(root, 'config')).listen(
    0,
    '127.0.0.1',
  )
  await once(app, 'listening')
  const address = app.address()
  if (!address || typeof address === 'string') throw Error()
  url = 'http://127.0.0.1:' + address.port
  await page.goto(url)
  await expect(page.locator('article h1')).toHaveText('가이드')
})
test.afterEach(async () => {
  app.closeAllConnections()
  app.close()
  await rm(root, { recursive: true, force: true })
})
test('블록, 수식과 위키 링크를 마크다운으로 저장하고 편집하지 않은 문법을 유지한다', async ({
  page,
}) => {
  await button(page, '편집').click()
  const editor = page.getByLabel('블록 본문')
  await expect(editor.locator('.katex')).toHaveCount(2)
  await expect(editor.locator('table')).toBeVisible()
  await expect(editor.locator('pre code')).toHaveText('const a = `z`;')
  await button(page, '완료').click()
  expect(await readFile(join(root, 'vault', '가이드.md'), 'utf8')).toBe(raw)
  await button(page, '편집').click()
  await editor.locator('p').last().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await page.getByRole('option', { name: '제목 2' }).click()
  await expect(editor).toBeFocused()
  await page.keyboard.insertText('추가 제목')
  await expect(editor.locator('h2').last()).toHaveText('추가 제목')
  await page.keyboard.press('Enter')
  await expect(editor.locator(':scope > h2 + p').last()).toBeEmpty()
  await page.keyboard.type('[[other]]')
  await button(page, '인라인 수식').click()
  await page.getByLabel('LaTeX 수식').fill('c^2')
  await button(page, '삽입').click()
  await button(page, '마크다운 원문').click()
  const expected = raw + '\n\n## 추가 제목\n\n[[other]]$c^2$'
  await expect(page.getByLabel('마크다운 본문')).toHaveValue(expected)
  await button(page, '블록 편집').click()
  await expect(editor.locator('.katex')).toHaveCount(3)
  await button(page, '완료').click()
  await expect(button(page, '편집')).toBeVisible()
  await expect(page.locator('article h2').last()).toHaveText('추가 제목')
  expect((await readFile(join(root, 'vault', '가이드.md'), 'utf8')).endsWith(expected)).toBeTruthy()
})
test('새 공간에 Mac 폴더를 연결해 원본을 편집하고 첨부한 뒤 분리한다', async ({ page }) => {
  await sidebar(page)
  const delta = await page.locator('.new').evaluate((b) => {
    const center = (el: Element) => {
      const r = el.getBoundingClientRect()
      return r.x + r.width / 2
    }
    return Math.abs(center(b) - center(b.querySelector('span')!))
  })
  expect(delta).toBeLessThan(1)
  await page.locator('.vault').click()
  await button(page, '새 워크스페이스').click()
  await page.getByLabel('워크스페이스 이름').fill('연구실')
  await button(page, '만들기').click()
  await page.waitForURL(/space=/)
  const space = new URL(page.url()).searchParams.get('space')!
  await sidebar(page)
  await expect(page.locator('.vault')).toHaveText('연구실')
  await expect(page.locator('.nav-scroll')).not.toContainText('가이드')
  await button(page, '폴더 연결').click()
  await button(page, 'Mac에서 폴더 선택').click()
  await page.getByLabel('상위 폴더').fill('프로젝트')
  await page.getByLabel('표시할 폴더 이름').fill('업무')
  await button(page, '연결하기').click()
  await page.locator('.nav-scroll').getByRole('button', { name: '회의록', exact: true }).click()
  await expect(page.locator('article p')).toHaveText('원본')
  await button(page, '편집').click()
  await page.getByLabel('블록 본문').fill('수정됨')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await button(page, '이미지·영상').click()
  await page.getByLabel('첨부파일', { exact: true }).setInputFiles({
    name: '그림.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  })
  await expect(page.locator('.kivo-editor img[alt="그림.png"]')).toBeVisible()
  await button(page, '완료').click()
  await expect(button(page, '편집')).toBeVisible()
  const image = page.getByRole('img', { name: '그림.png' })
  await expect(image).toHaveAttribute('src', new RegExp('space=' + space))
  await expect.poll(() => image.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBe(1)
  const path = join(root, 'docs', '회의록.md')
  const changed = await readFile(path, 'utf8')
  expect(changed).toContain('수정됨')
  expect(changed).toContain('![그림.png](attachments/')
  await sidebar(page)
  await button(page, '폴더 연결').click()
  page.once('dialog', (dialog) => dialog.accept())
  await button(page, '프로젝트/업무 연결 해제').click()
  await expect(button(page, '프로젝트/업무 연결 해제')).toHaveCount(0)
  expect(await readFile(path, 'utf8')).toBe(changed)
  await page.goto(url)
  await expect(page.locator('article h1')).toHaveText('가이드')
})
test('Notion 페이지를 읽고 독립된 KIVO 마크다운 사본으로 저장한다', async ({ page }) => {
  const space = { id: 'notion-test', name: '외부 팀' }
  const item = { id: 'note', title: '외부 자료', url: 'https://www.notion.so/' }
  let connected = false
  await page.route('**/api/notion/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith('/connect')) connected = true
    const json = path.endsWith('/connect')
      ? space
      : path.endsWith('/spaces')
        ? { spaces: connected ? [space] : [], oauth: false }
        : path.endsWith('/pages')
          ? { pages: [item], nextCursor: null }
          : { markdown: '**가져온 내용**', truncated: false }
    await route.fulfill({ json })
  })
  await sidebar(page)
  await page.locator('.vault').click()
  await button(page, 'Notion 계정 연결').click()
  await page.getByPlaceholder('발급받은 토큰 붙여넣기').fill('test-token')
  await button(page, '연결').click()
  await expect(page.locator('main h1')).toHaveText('외부 팀')
  await button(page, '외부 자료').click()
  await expect(page.locator('article strong')).toHaveText('가져온 내용')
  await expect(page.locator('.metadata')).toContainText('읽기 전용')
  await button(page, 'KIVO에 사본 저장').click()
  await button(page, '사본 저장').click()
  await expect(button(page, '편집')).toBeVisible()
  expect(await readFile(join(root, 'vault', '외부 자료.md'), 'utf8')).toContain('**가져온 내용**')
})
test('직접 추가한 하이퍼링크와 언어를 지정한 코드 블록을 Markdown으로 기록한다', async ({ page }) => {
  await sidebar(page)
  await page.locator('.new').click()
  await page.getByLabel('문서 제목').fill('링크 실험')
  await button(page, '만들기').click()
  const editor = page.getByLabel('블록 본문')
  await expect(editor).toBeFocused()
  await button(page, '하이퍼링크').click()
  await page.getByLabel('링크 주소').fill('https://example.com/')
  await page.getByLabel('표시할 글자').fill('참고')
  await button(page, '삽입').click()
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/')
  await expect(editor).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(editor.locator('p')).toHaveCount(2)
  await button(page, '블록 추가').click()
  await page.getByRole('option', { name: '코드 블록' }).click()
  await expect(editor).toBeFocused()
  await page.keyboard.insertText('const ok = x < y && true;')
  await page.getByPlaceholder('예: python').fill('ts')
  await button(page, '완료').click()
  await expect(button(page, '편집')).toBeVisible()
  const saved = await readFile(join(root, 'vault', '링크 실험.md'), 'utf8')
  expect(saved).toContain('[참고](https://example.com/)\n\n```ts\nconst ok = x < y && true;\n```')
})

test('Notion 로그인 우선, 토큰 발급 가이드와 로그인 취소 후 재시도', async ({ page }) => {
  const login = 'https://mcp.notion.com/authorize?state=only-for-test'
  let authorized = 0
  await page.route('**/api/notion/**', async (route) => {
    const req = route.request()
    if (req.url().endsWith('/authorize')) {
      expect(req.method()).toBe('POST')
      expect(req.postDataJSON()).toEqual({})
      authorized++
      return route.fulfill({ json: { url: login } })
    }
    await route.fulfill({ json: { oauth: true, search: true, spaces: [] } })
  })
  await page.route('https://mcp.notion.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<a href="' + url + '/?notionError=1">취소</a>',
    }),
  )
  await sidebar(page)
  await page.locator('.vault').click()
  await button(page, 'Notion 계정 연결').click()
  await expect(button(page, 'Notion으로 로그인')).toBeVisible()
  await expect(page.locator('.notion-permissions')).toContainText('재시작 후에도 연결을 유지합니다')
  await expect(page.getByPlaceholder('발급받은 토큰 붙여넣기')).toHaveCount(0)
  await button(page, 'Notion으로 로그인').click()
  await expect(page).toHaveURL(login)
  await page.getByRole('link', { name: '취소' }).click()
  await expect(page.getByRole('alert')).toContainText('로그인이 취소')
  expect(authorized).toBe(1)
  await button(page, '개인 토큰으로 연결하기').click()
  const guide = page.locator('.token-guide')
  await expect(guide.locator('li')).toHaveCount(4)
  await expect(guide.getByRole('link')).toHaveAttribute(
    'href',
    'https://www.notion.so/developers/tokens',
  )
  for (const step of ['New token', '워크스페이스', 'Notion API', '만료', 'Create token', '한 번만'])
    await expect(guide).toContainText(step)
  await expect(page.getByPlaceholder('발급받은 토큰 붙여넣기')).toHaveAttribute('type', 'password')
  expect(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
})
test('Notion 홈은 폴더 없이 페이지를 보여주고 섹션과 검색을 전환한다', async ({ page }) => {
  const space = { id: 'team', name: '문서 팀', sections: ['recent', 'favorites', 'private', 'shared'] }
  const first = { id: 'a', title: '기본 문서', url: 'https://www.notion.so/' }
  const other = { id: 'b', title: '하위 페이지', parentId: 'a', url: first.url }
  let reads = 0
  await page.route('**/api/notion/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (pathname.endsWith('/spaces'))
      return route.fulfill({ json: { spaces: [space], search: true, oauth: true } })
    if (pathname.endsWith('/pages')) {
      const source = searchParams.get('source'),
        query = searchParams.get('query')
      const pages = query
        ? [{ ...other, title: '검색된 문서' }]
        : source === 'favorites'
          ? [other]
          : [first, other]
      return route.fulfill({ json: { pages, nextCursor: null } })
    }
    reads++
    await route.fulfill({ json: { markdown: '본문입니다.', truncated: false } })
  })
  await page.goto(url + '/?notion=team')
  await expect(page.locator('main h1')).toHaveText('문서 팀')
  await expect(page.locator('main .notion-page')).toHaveCount(2)
  await expect(page.locator('main [aria-expanded]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '폴더 연결' })).toHaveCount(0)
  expect(reads).toBe(0)
  await sidebar(page)
  await button(page, '즐겨찾기').click()
  await expect(page.locator('main .notion-page')).toHaveCount(1)
  await expect(page.locator('main .notion-page')).toHaveText('하위 페이지')
  await page.getByLabel('페이지 검색').fill('검색')
  await page.locator('main').getByRole('button', { name: '검색된 문서' }).click()
  await expect(page.locator('article p')).toHaveText('본문입니다.')
  await button(page, '워크스페이스로 돌아가기').click()
  await expect(page.locator('main .notion-page')).toHaveText('검색된 문서')
  expect(reads).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('Notion 워크스페이스는 이름이 같은 실제 홈과 다단 본문을 열고 링크와 목록을 오간다', async ({
  page,
}) => {
  const space = { id: 'work', name: '디자인 팀', database: true, sections: ['recent', 'favorites'] }
  const home = { id: 'home', url: 'https://app.notion.com/p/home', title: space.name }
  const sub = {
    id: '7ca63e07-9613-4724-86d7-a7cda964e4bb',
    url: 'https://app.notion.com/p/7ca63e079613472486d7a7cda964e4bb',
    title: '프로젝트 계획',
  }
  const source = '34dd39fa-5652-4d27-baf5-834a7e75b6ca'
  const markup = [
    '<b>팀의 작업 공간</b>',
    '',
    '<columns>',
    '<column ratio="25">',
    '## 팀 소개',
    '',
    '---',
    '',
    '<page url="' + sub.url + '">',
    sub.title,
    '</page>',
    '</column>',
    '<column ratio="25">',
    '## 자료실',
    '',
    '<callout>',
    '<unknown url="' + sub.url + '#abcdef" alt="alias" />',
    '</callout>',
    '</column>',
    '<column ratio="50">',
    '## 회의',
    '',
    '---',
    '',
    '<database url="https://app.notion.com/p/' +
      source +
      '" data-source-url="collection://' +
      source +
      '" inline="true">',
    '회의 자료',
    '</database>',
    '</column>',
    '</columns>',
  ].join('\n')
  await page.route('**/api/notion/**', async (route) => {
    const u = new URL(route.request().url())
    const path = u.pathname
    const json = path.endsWith('/spaces')
      ? { oauth: true, search: true, spaces: [space] }
      : path.endsWith('/pages')
        ? {
            pages: u.searchParams.get('query')
              ? [
                  { ...home, id: 'unrelated', title: home.title + ' 소개' },
                  { ...home, id: 'second' },
                  home,
                ]
              : [sub],
            homeId: home.id,
            nextCursor: null,
          }
        : path.endsWith('/pages/home')
          ? {
              markdown: markup,
              truncated: false,
              appearance: { links: { abcdef: { label: '공용 계정 사용 가이드' } } },
              icon: '📝',
            }
          : path.endsWith('/database/' + source)
            ? {
                pages: [
                  { ...sub, title: '회의 01', tag: '중회의실', date: '2026-11-24' },
                  { ...sub, id: 'other', title: '회의 02' },
                ],
                nextCursor: null,
              }
            : { markdown: '일반 **마크다운**', truncated: false }
    await route.fulfill({ json })
  })
  await page.goto(url + '/?notion=work')
  await expect(page.locator('article>h1')).toHaveText(space.name)
  await expect(page.locator('.nt-cover')).toBeVisible()
  await expect(page.locator('article strong')).toHaveText('팀의 작업 공간')
  await expect(page.locator('.nt-column')).toHaveCount(3)
  const rects = await page.locator('.nt-column').evaluateAll((nodes) =>
    nodes.map((n) => {
      const { width, x, y } = n.getBoundingClientRect()
      return { width, x, y }
    }),
  )
  if (page.viewportSize()!.width > 840) {
    expect(Math.abs(rects[0].y - rects[2].y)).toBeLessThan(2)
    expect(rects[2].width / rects[0].width).toBeCloseTo(2, 1)
  } else {
    expect(rects[2].x).toBeCloseTo(rects[0].x)
    expect(rects[2].y).toBeGreaterThan(rects[1].y)
  }
  await expect(page.locator('.nt-callout a')).toHaveText('공용 계정 사용 가이드')
  await expect(page.locator('.nt-db-row')).toHaveCount(2)
  await button(page, '목록에서 찾기').click()
  await page.getByLabel('데이터베이스 검색').fill('중회의실')
  await expect(page.locator('.nt-db-row')).toHaveCount(1)
  await expect(page.locator('.nt-db-row time')).toHaveText('@November 24, 2026')
  await expect(page.locator('main')).not.toContainText('<column')
  expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
  await page.getByRole('link', { name: '프로젝트 계획' }).click()
  await expect(page.locator('article strong')).toHaveText('마크다운')
  await button(page, '워크스페이스로 돌아가기').click()
  await expect(page.locator('.nt-column')).toHaveCount(3)
  await button(page, '워크스페이스로 돌아가기').click()
  await expect(page.getByLabel('페이지 검색')).toBeVisible()
  await button(page, '홈 페이지 열기').click()
  await expect(page.locator('.nt-column')).toHaveCount(3)
})

test('Notion 재연결 링크는 승인 요청 없이 로그인 창만 연다', async ({ page }) => {
  let requests = 0
  await page.route('**/api/notion/**', (route) => {
    if (!route.request().url().endsWith('/spaces')) requests++
    return route.fulfill({ json: { spaces: [], oauth: true, search: true } })
  })
  await page.goto(url + '/?notion=connect')
  await expect(button(page, 'Notion으로 로그인')).toBeVisible()
  expect(requests).toBe(0)
})
