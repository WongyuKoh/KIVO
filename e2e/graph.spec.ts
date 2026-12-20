import { test, expect, type Page, type Locator } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../server/app'
import { Vault } from '../server/vault'
import { fakeCli } from '../tests/fakeCli'

let dir: string, url: string, app: Server
const longTitle = '이번 달에 읽고 싶은 책과 다시 꺼내 볼 긴 독서 기록'.repeat(2)

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kivo-graph-'))
  await fakeCli(dir)
  await mkdir(join(dir, '회의'))
  await writeFile(join(dir, '시작.md'), '본문에만 있는 열쇳말 [[계획]]')
  await writeFile(join(dir, '회의', '계획.md'), '[[시작]] [[일정]]')
  await writeFile(join(dir, '일정.md'), '마감')
  await writeFile(join(dir, longTitle + '.md'), '혼자 보는 서재')
  app = createServer(createApp(new Vault(dir), ''))
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const addr = app.address()
  if (!addr || typeof addr === 'string') throw Error()
  url = 'http://127.0.0.1:' + addr.port + '/#graph'
})

test.afterEach(async () => {
  app.closeAllConnections()
  app.close()
  await rm(dir, { recursive: true, force: true })
})

const node = (page: Page, name: string) =>
  page.locator('.graph-canvas').getByRole('button', { name, exact: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function center(locator: Locator) {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
async function span(page: Page) {
  const from = await center(node(page, '시작').locator('circle'))
  const to = await center(node(page, '계획').locator('circle'))
  return Math.hypot(to.x - from.x, to.y - from.y)
}

test('50개를 넘어도 본문 일치 문서와 이웃 한 단계만 찾고 키보드로 연다', async ({ page }) => {
  await Promise.all(
    Array.from({ length: 64 }, (_, i) => writeFile(join(dir, '공책 ' + i + '.md'), '연습')),
  )
  await page.goto(url)
  const nodes = page.locator('.graph-canvas g')
  await expect(nodes).toHaveCount(68)
  await expect(page.locator('.graph')).toContainText('연결 2개')
  await expect(page.locator('main h1')).toHaveCount(0)
  const search = page.getByLabel('그래프 검색', { exact: true })
  await search.fill('열쇳말')
  await expect(nodes).toHaveCount(2)
  await expect(node(page, '시작')).toHaveClass(/graph-match/)
  await expect(node(page, '계획')).toBeVisible()
  await search.fill('검색 결과 없음')
  await expect(page.getByText('검색 조건에 맞는 문서가 없습니다.')).toBeVisible()
  await button(page, '모든 문서 표시').click()
  await expect(search).toHaveValue('')
  await expect(nodes).toHaveCount(68)
  await node(page, '공책 63').press('Enter')
  await expect(page.locator('article h1')).toHaveText('공책 63')
})

test('한 문서에 초점을 두면 직접 연결만 강조하고, 스페이스로 연다', async ({ page }) => {
  await page.goto(url)
  const start = node(page, '시작'),
    plan = node(page, '계획')
  await expect(start).toBeVisible()
  const radius = async (g: Locator) => Number(await g.locator('circle').getAttribute('r'))
  expect(await radius(plan)).toBeGreaterThan(await radius(start))
  await start.hover()
  await expect(start).toHaveClass(/graph-active/)
  await expect(plan).toHaveClass(/graph-neighbor/)
  await expect(node(page, '일정')).toHaveClass(/graph-muted/)
  await plan.focus()
  await expect(node(page, '일정')).toHaveClass(/graph-neighbor/)
  await expect(node(page, longTitle)).toHaveClass(/graph-muted/)
  await plan.press('Space')
  await expect(page.locator('article h1')).toHaveText('계획')
})

test('설정에서 연결 없는 문서와 폴더 색상, 크기, 두께, 거리, 기본값을 다룬다', async ({ page }) => {
  await page.goto(url)
  const dot = node(page, '시작').locator('circle')
  await expect(dot).toBeVisible()
  const initial = await dot.getAttribute('fill')
  await button(page, '그래프 설정').click()
  await page.getByLabel('연결 없는 문서 표시').uncheck()
  await expect(page.locator('.graph-canvas g')).toHaveCount(3)
  await page.getByLabel('폴더별 색상').check()
  expect(await dot.getAttribute('fill')).not.toBe(initial)
  expect(await dot.getAttribute('fill')).not.toBe(
    await node(page, '계획').locator('circle').getAttribute('fill'),
  )
  const before = Number(await dot.getAttribute('r'))
  await page.getByLabel('노드 크기').press('End')
  expect(Number(await dot.getAttribute('r'))).toBeCloseTo(2 * before)
  await page.getByLabel('선 두께').press('End')
  await expect(page.locator('.graph-canvas path').first()).toHaveAttribute('stroke-width', '3')
  const spacing = await span(page)
  await page.getByLabel('연결 거리').press('End')
  await expect.poll(() => span(page)).toBeGreaterThan(1.15 * spacing)
  await button(page, '기본값 복원').click()
  await expect(page.locator('.graph-canvas g')).toHaveCount(4)
  await expect(dot).toHaveAttribute('fill', initial!)
  await page.keyboard.press('Escape')
  await expect(button(page, '그래프 설정')).toHaveAttribute('aria-expanded', 'false')
})

test('빈 곳과 노드를 따로 끌고, 휠로 확대하고 전체를 다시 맞춘다', async ({ page, isMobile }) => {
  await page.goto(url)
  const svg = page.locator('.graph-canvas svg')
  const dot = node(page, '시작').locator('circle')
  await expect(dot).toBeVisible()
  const rect = (await svg.boundingBox())!
  const before = await center(dot)
  const spacing = await span(page)
  const label = node(page, '시작').locator('text')
  const font = await label.evaluate((el) => getComputedStyle(el).fontSize)
  const drag = async (x: number, y: number) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 32, y + 21, { steps: 6 })
    await page.mouse.up()
  }
  await drag(rect.x + 15, rect.y + 95)
  expect((await center(dot)).x).toBeCloseTo(before.x + 32, 0)
  expect(await span(page)).toBeCloseTo(spacing, 0)
  if (isMobile) await svg.press('+')
  else await page.mouse.wheel(0, -130)
  await expect.poll(() => span(page)).toBeGreaterThan(spacing * 1.1)
  await button(page, '전체 맞춤').click()
  expect((await center(dot)).x).toBeCloseTo(before.x, 0)
  await button(page, '확대').click()
  expect(await span(page)).toBeGreaterThan(spacing)
  await expect(label).toHaveCSS('font-size', font)
  await button(page, '축소').click()
  await drag(before.x, before.y)
  await expect(page).toHaveURL(url)
  expect((await center(dot)).y).toBeCloseTo(before.y + 21, 0)
})

test.describe('터치', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } })

  test('긴 제목을 줄여도 좁은 화면을 넘지 않고 탭하면 문서를 연다', async ({ page }) => {
    await page.goto(url)
    await page.getByLabel('그래프 검색', { exact: true }).fill('서재')
    const book = node(page, longTitle)
    await expect(page.locator('.graph-canvas g')).toHaveCount(1)
    await expect(book.locator('text')).toContainText('…')
    await expect(book).toBeInViewport({ ratio: 0.999 })
    await expect(button(page, '전체 맞춤')).toBeInViewport({ ratio: 1 })
    expect(
      await page
        .locator('main')
        .evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth),
    ).toBe(true)
    await book.tap()
    await expect(page.locator('article h1')).toHaveText(longTitle)
  })

  test('문서를 옮기다 두 손가락으로 확대하면 위치를 유지하고 문서를 열지 않는다', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Playwright에서 다중 터치 입력은 Chromium CDP로 보냅니다.')
    await page.goto(url)
    const dot = node(page, '시작').locator('circle')
    await expect(dot).toBeVisible()
    const start = await center(dot)
    const dx = start.x < 160 ? 1 : -1
    const a = { x: start.x + dx * 28, y: start.y + 18 }
    const session = await page.context().newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [a] })
    await expect.poll(async () => (await center(dot)).x).toBeCloseTo(a.x, 0)
    const before = await span(page)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [a, { x: a.x + dx * 40, y: a.y }],
    })
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [a, { x: a.x + dx * 94, y: a.y }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => span(page)).toBeGreaterThan(before * 1.5)
    await expect(page).toHaveURL(url)
    const zoomed = await span(page)
    await button(page, '그래프 설정').tap()
    await page.getByLabel('연결 거리').press('End')
    await expect.poll(() => span(page)).toBeGreaterThan(zoomed * 1.1)
    expect((await center(dot)).x).toBeCloseTo(a.x, 0)
    expect((await center(dot)).y).toBeCloseTo(a.y, 0)
  })
})
