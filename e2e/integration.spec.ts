import { test, expect, type Page } from '@playwright/test'
import type { Server } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { createApp } from '../server/app'
import { Vault } from '../server/vault'

let root: string, app: Server, url: string
let testRoutes: ReturnType<typeof express.Router>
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
  testRoutes = express.Router()
  app = express()
    .use(testRoutes)
    .use(createApp(new Vault(base), '', false, '내 문서함', picker, join(root, 'config')))
    .listen(0, '127.0.0.1')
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
  await expect(page.locator('.nt-db-row').first()).toContainText('회의 01')
  await expect(page.locator('.nt-db-row').first().locator('.nt-tag')).toHaveText('중회의실')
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

test('Notion의 색상·토글·표·미리보기와 갤러리 보기를 읽기 전용 화면에 표시한다', async ({ page }) => {
  const space = { id: 'design', name: '디자인 팀', database: true, sections: ['recent'] }
  const home = { id: 'home', url: 'https://app.notion.com/p/home', title: space.name }
  const source = '34dd39fa-5652-4d27-baf5-834a7e75b6ca'
  const imageSource =
    'notion-file-block://11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222?space_id=33333333-3333-4333-8333-333333333333&name=diagram.png'
  const videoSource =
    'notion-file-block://11111111-1111-4111-8111-111111111111/44444444-4444-4444-8444-444444444444?space_id=33333333-3333-4333-8333-333333333333&name=clip.mp4'
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const mp4 =
    'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAPWbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAggAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAwF0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAggAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAAAkAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAIIAAAEAAABAAAAAAJ5bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAGgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACJG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAeRzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAJABIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAK/+EAGWdkAAqs2UR/nwEQAAADABAAAAMDIPEiWWABAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAANV0AAAAAAAAAGHN0dHMAAAAAAAAAAQAAAA0AAAIAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAAB4Y3R0cwAAAAAAAAANAAAAAQAABAAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAA0AAAABAAAASHN0c3oAAAAAAAAAAAAAAA0AAALTAAAADgAAAAwAAAAMAAAADAAAABQAAAAOAAAADAAAAAwAAAATAAAADgAAAAwAAAAMAAAAFHN0Y28AAAAAAAAAAQAABAYAAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYzLjEuMTAyAAAACGZyZWUAAAOAbWRhdAAAAq4GBf//qtxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjIgYjM1NjA1YSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDM6MHgxMTMgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0yNSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAB1liIQAO//+906/AptUwioDklcK6oO6CtinTypt3QAAAApBmiRsQ3/+p+5AAAAACEGeQniF/xExAAAACAGeYXRCvxSwAAAACAGeY2pCvxSxAAAAEEGaaEmoQWiZTAhn//6e/IEAAAAKQZ6GRREsL/8RMQAAAAgBnqV0Qr8UsQAAAAgBnqdqQr8UsAAAAA9BmqxJqEFsmUwIV//+OlIAAAAKQZ7KRRUsL/8RMQAAAAgBnul0Qr8UsAAAAAgBnutqQr8UsA=='
  const markup = `<h3>공지 <code><hr></code></h3>
<p><span color="red"><u>중요</u></span> <date start="2026-11-17" start-time="09:30" /></p>
<toggle heading="h2">자세히 보기

  - 숨긴 항목</toggle>
<table fit-page-width="true" header-row="true"><tr><th>이름</th><th>값</th></tr><tr><td>하나</td><td><b>둘</b></td></tr></table>
<image source="${imageSource}" />
<video source="${videoSource}" />
<link-preview url="https://app.notion.com/p/home" source="https://example.com/docs" />
<synced-block-reference url="https://app.notion.com/p/other" notice="private"></synced-block-reference>
<database url="https://app.notion.com/p/${source}" data-source-url="collection://${source}" inline="true">모집</database>`
  await page.route('**/api/notion/**', async (route) => {
    const requestUrl = new URL(route.request().url())
    const path = requestUrl.pathname
    if (path.endsWith('/file')) {
      const reference = requestUrl.searchParams.get('source')
      if (reference === imageSource)
        return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(png, 'base64') })
      if (reference === videoSource)
        return route.fulfill({
          status: 200,
          contentType: 'video/mp4',
          ...(route.request().method() !== 'HEAD' && { body: Buffer.from(mp4, 'base64') }),
        })
      return route.fulfill({ status: 404, json: { error: '파일을 찾을 수 없습니다.' } })
    }
    const json = path.endsWith('/spaces')
      ? { oauth: true, search: true, spaces: [space] }
      : path.endsWith('/pages')
        ? { pages: [home], homeId: home.id, nextCursor: null }
        : path.endsWith('/pages/home')
          ? { markdown: markup, truncated: false, fullWidth: true, smallText: true }
          : path.endsWith('/database/' + source)
            ? {
                view: {
                  type: 'gallery',
                  displayProperties: ['공고명', '모집 상태', '모집 스택'],
                },
                pages: [
                  {
                    id: 'row1',
                    title: '공고 하나',
                    url: 'https://app.notion.com/p/row1',
                    properties: [
                      { name: '모집 상태', values: ['모집 중'] },
                      { name: '모집 스택', values: ['FE', 'BE'] },
                    ],
                  },
                  {
                    id: 'row2',
                    title: '공고 둘',
                    url: 'https://app.notion.com/p/row2',
                    properties: [{ name: '모집 상태', values: ['모집 마감'] }],
                  },
                ],
                nextCursor: null,
              }
            : { markdown: '', truncated: false }
    await route.fulfill({ json })
  })
  await page.goto(url + '/?notion=design')
  await expect(page.locator('article>h1')).toHaveText(space.name)
  await expect(page.locator('main.nt-sheet')).toHaveClass(/nt-wide/)
  await expect(page.locator('main.nt-sheet')).toHaveClass(/nt-small-text/)
  await expect(page.locator('article h3')).toContainText('공지')
  await expect(page.locator('article h3 code')).toHaveText('<hr>')
  const important = page.locator('.nt-inline.nt-underline.nt-color-red')
  await expect(important).toHaveText('중요')
  expect(await important.evaluate((node) => getComputedStyle(node).textDecorationLine)).toContain(
    'underline',
  )
  await expect(page.locator('.nt-mention')).toContainText('2026년 11월 17일 09:30')
  const toggle = page.locator('.nt-toggle')
  await expect(toggle.locator('.nt-toggle-body')).not.toBeVisible()
  await toggle.locator('summary').click()
  await expect(toggle.locator('.nt-toggle-body')).toBeVisible()
  await expect(toggle.locator('.nt-toggle-body')).toContainText('숨긴 항목')
  await expect(page.locator('.nt-table th')).toHaveCount(2)
  await expect(page.locator('.nt-table td')).toHaveText(['하나', '둘'])
  const image = page.locator('.nt-media-image img')
  await expect(image).toBeVisible()
  await expect(image).toHaveAttribute('src', /\/api\/notion\/design\/file\?source=/)
  await expect
    .poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth > 0))
    .toBeTruthy()
  const videoBlock = page.locator('.nt-media-video')
  await videoBlock.scrollIntoViewIfNeeded()
  const video = videoBlock.locator('video')
  await expect(video).toBeVisible()
  await expect
    .poll(() =>
      video.evaluate((node) => {
        const player = node as HTMLVideoElement
        return player.readyState >= 1 && player.videoWidth > 0
      }),
    )
    .toBeTruthy()
  await expect(page.locator('.nt-media-placeholder')).toHaveCount(0)
  await expect(page.locator('.nt-bookmark')).toHaveAttribute('href', 'https://example.com/docs')
  await expect(page.getByRole('note')).toContainText('공유되어 있지 않습니다')
  await expect(page.locator('.nt-gallery-card')).toHaveCount(2)
  await expect(page.locator('.nt-gallery-card').first()).toContainText('공고 하나')
  await expect(page.locator('.nt-gallery-card').first().locator('.nt-prop-value')).toHaveText([
    '모집 중',
    'FE',
    'BE',
  ])
  const text = await page.locator('main').innerText()
  expect(text).not.toMatch(/<span|<\/code>|notion-file-block:\/\/|discussion:\/\//)
  expect(
    await page.locator('main').evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBeTruthy()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('Notion 대용량 첨부 동영상은 인라인 요청 없이 클릭할 때 새 탭에서 연다', async ({ page }) => {
  const space = { id: 'media', name: '미디어 문서' }
  const home = { id: 'home', url: 'https://app.notion.com/p/home', title: space.name }
  const largeSource =
    'notion-file-block://11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222?name=large.mp4'
  const notionPlayback = url + '/mock-notion-playback'
  const fileRequests: string[] = []
  const notionRequests: string[] = []
  // Exercise browser redirect handling without contacting Notion or mocking a 302 in Playwright.
  testRoutes.get('/mock-notion-playback', (req, res) => {
    notionRequests.push(req.method)
    res.type('html').send('<h1>Notion 동영상 페이지</h1>')
  })
  testRoutes.get('/api/notion/spaces', (_req, res) => {
    res.json({ oauth: true, search: true, spaces: [space] })
  })
  testRoutes.get('/api/notion/media/pages', (_req, res) => {
    res.json({ pages: [home], homeId: home.id, nextCursor: null })
  })
  testRoutes.get('/api/notion/media/pages/home', (_req, res) => {
    res.json({ markdown: `<video source="${largeSource}">영상 설명</video>`, truncated: false })
  })
  testRoutes.get('/api/notion/media/file', (req, res) => {
    if (req.query.source !== largeSource) return res.sendStatus(404)
    fileRequests.push(req.method)
    res.redirect(302, notionPlayback)
  })

  await page.goto(url + '/?notion=media')
  const block = page.locator('.nt-media-video')
  await block.scrollIntoViewIfNeeded()
  const play = block.getByRole('link', { name: 'Notion에서 재생', exact: true })
  await expect(play).toBeVisible()
  await expect(block.locator('figcaption')).toHaveText('영상 설명')
  await expect(block.locator('video')).toHaveCount(0)
  expect(fileRequests).toEqual(['HEAD'])
  expect(notionRequests).toEqual([])

  const [newTab] = await Promise.all([page.context().waitForEvent('page'), play.click()])
  try {
    await expect(newTab).toHaveURL(notionPlayback)
    await expect(newTab.getByRole('heading')).toHaveText('Notion 동영상 페이지')
    await expect(page).toHaveURL(url + '/?notion=media')
    expect(fileRequests).toEqual(['HEAD', 'GET'])
    expect(notionRequests).toEqual(['GET'])
  } finally {
    await newTab.close()
  }
})

test('Notion 보드와 표 보기는 활성 보기의 그룹과 열을 표시한다', async ({ page }) => {
  const space = { id: 'views', name: '운영 팀', database: true, sections: ['recent'] }
  const home = { id: 'home', url: 'https://app.notion.com/p/home', title: space.name }
  const board = '11111111-1111-4111-8111-111111111111'
  const table = '22222222-2222-4222-8222-222222222222'
  const markup = `<database url="https://app.notion.com/p/${board}" data-source-url="collection://${board}" inline="true">모집 보드</database>
<database url="https://app.notion.com/p/${table}" data-source-url="collection://${table}" inline="true">운영 표</database>`
  await page.route('**/api/notion/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const json = path.endsWith('/spaces')
      ? { oauth: true, search: true, spaces: [space] }
      : path.endsWith('/pages')
        ? { pages: [home], homeId: home.id, nextCursor: null }
        : path.endsWith('/pages/home')
          ? { markdown: markup, truncated: false }
          : path.endsWith('/database/' + board)
            ? {
                view: {
                  type: 'board',
                  displayProperties: ['공고명'],
                  groupBy: { property: '모집 스택', propertyType: 'multi_select' },
                },
                pages: [
                  {
                    id: 'b1',
                    title: '백엔드 공고',
                    url: 'https://app.notion.com/p/b1',
                    groupValues: ['BE'],
                  },
                  {
                    id: 'b2',
                    title: '풀스택 공고',
                    url: 'https://app.notion.com/p/b2',
                    groupValues: ['FE', 'BE'],
                  },
                ],
                nextCursor: null,
              }
            : path.endsWith('/database/' + table)
              ? {
                  view: { type: 'table', displayProperties: ['공고명', '상태', '담당자'] },
                  pages: [
                    {
                      id: 't1',
                      title: '첫째 행',
                      url: 'https://app.notion.com/p/t1',
                      cells: { 공고명: ['첫째 행'], 상태: ['모집 중'], 담당자: ['사용자 2명'] },
                    },
                  ],
                  nextCursor: null,
                }
              : { markdown: '', truncated: false }
    await route.fulfill({ json })
  })
  await page.goto(url + '/?notion=views')
  await expect(page.locator('article>h1')).toHaveText(space.name)
  const groups = page.locator('.nt-board-group')
  await expect(groups).toHaveCount(2)
  await expect(groups.nth(0)).toContainText('BE')
  await expect(groups.nth(0)).toContainText('백엔드 공고')
  await expect(groups.nth(0)).toContainText('풀스택 공고')
  await expect(groups.nth(1)).toContainText('FE')
  await expect(groups.nth(1)).toContainText('풀스택 공고')
  await expect(groups.nth(1)).not.toContainText('백엔드 공고')
  await expect(page.locator('.nt-board-card')).toHaveCount(3)
  await expect(page.locator('.nt-data-table th')).toHaveText(['공고명', '상태', '담당자'])
  await expect(page.locator('.nt-data-table td')).toHaveText(['첫째 행', '모집 중', '사용자 2명'])
  expect(
    await page.locator('main').evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBeTruthy()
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
