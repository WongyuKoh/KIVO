import { test, expect, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Vault } from '../server/vault'
import { createApp } from '../server/app'
import { fakeCli } from '../tests/fakeCli'

let dir: string, url: string
let readCalls: Awaited<ReturnType<typeof fakeCli>>
let app: Server
async function start(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error()
  return 'http://127.0.0.1:' + addr.port
}
test.beforeEach(async ({ page }) => {
  dir = await mkdtemp(join(tmpdir(), 'kivo-browser-'))
  await mkdir(join(dir, '회의'))
  await writeFile(join(dir, '가이드.md'), '## 오늘 할 일\n\n- [ ] 자료 검토\n\n[[회의록]]')
  await writeFile(
    join(dir, '회의', '회의록.md'),
    '---\ntags: [팀]\n---\n공개 일정은 금요일입니다. [[가이드]]',
  )
  await writeFile(join(dir, '보관.md'), '모델에 보내지 않을 비공개 문장')
  readCalls = await fakeCli(dir)
  app = createServer(createApp(new Vault(dir), ''))
  url = await start(app)
  await page.goto(url)
  await expect(page.locator('article h1')).toHaveText('가이드')
})
test.afterEach(async () => {
  app?.closeAllConnections()
  app?.close()
  await rm(dir, { recursive: true, force: true })
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const nav = async (page: Page) => {
  if (await button(page, '사이드바 열기').isVisible()) await button(page, '사이드바 열기').click()
}

test('기존 문서 탐색, 위키 링크, 검색, 편집 및 다른 기기 반영', async ({ page, context }) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.locator('article a').click()
  await expect(page.locator('article h1')).toHaveText('회의록')
  await nav(page)
  await page.locator('.nav-main').getByText('검색').click()
  await page.getByLabel('문서 검색어').fill('오늘 할 일')
  await page.locator('.hits button').first().click()
  const peer = await context.newPage()
  await peer.goto(page.url())
  await expect(peer.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('checkbox').check()
  await expect.poll(() => readFile(join(dir, '가이드.md'), 'utf8')).toContain('[x]')
  await peer.bringToFront()
  await expect(peer.getByRole('checkbox')).toBeChecked({ timeout: 10000 })
  await peer.close()
  await button(page, '편집').click()
  await page.getByLabel('마크다운 본문').fill('## 수정한 내용\n\n**반영됨**')
  await button(page, '완료').click()
  await page.reload()
  await expect(page.locator('article strong')).toHaveText('반영됨')
})

test('관련 문서 선택 전에는 전송하지 않고, 선택한 문서만 모델에 보낸다', async ({ page }) => {
  const open = button(page, 'AI 질문 및 문서 정보')
  if (await open.isVisible()) await open.click()
  await page.getByLabel('문서에 질문').fill('공개 일정은 언제인가요?')
  await button(page, '관련 문서 찾기').click()
  await page.locator('.candidate').filter({ hasText: '회의록' }).click()
  await button(page, '가이드 제외').click()
  await expect(page.locator('.composer')).toContainText('GPT-6.3 Astra')
  await expect(page.locator('.assistant')).toContainText('OpenAI')
  await expect(page.locator('.assistant')).toContainText('전체 본문')
  await page.getByLabel('문서에 질문').press('Enter')
  await expect(button(page, 'AI에게 보내기')).toBeEnabled()
  expect(await readCalls()).toHaveLength(0)
  await button(page, 'AI에게 보내기').click()
  await expect(page.locator('.answer p')).toContainText('금요일입니다.')
  const calls = (await readCalls()).map((c) => c.input)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toContain('공개 일정은 금요일입니다.')
  expect(calls[0]).not.toContain('오늘 할 일')
  expect(calls[0]).not.toContain('비공개 문장')
  await page.locator('.answer button').first().click()
  await expect(page.locator('article h1')).toHaveText('회의록')
})

test('CLI를 꺼도 문서를 찾을 수 있고 Enter를 다시 눌러도 질문을 전송하지 않는다', async ({ page }) => {
  process.env.KIVO_CODEX_ENABLED = 'false'
  await page.reload()
  const open = button(page, 'AI 질문 및 문서 정보')
  await expect(page.locator('article h1')).toHaveText('가이드')
  if (await open.isVisible()) await open.click()
  const input = page.getByLabel('문서에 질문')
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/ask')) requests.push(request.url())
  })
  await input.fill('공개 일정')
  await input.press('Enter')
  await expect(page.locator('.candidate').filter({ hasText: '회의록' })).toBeVisible()
  await expect(button(page, '자료 복사')).toBeEnabled()
  await expect(button(page, 'AI에게 보내기')).toHaveCount(0)
  await expect(page.locator('.composer')).toContainText('사용 안 함')
  await input.press('Enter')
  await expect(button(page, '자료 복사')).toBeEnabled()
  expect(requests).toHaveLength(0)
  expect(await readCalls()).toHaveLength(0)
  await button(page, '설정 방법').click()
  await expect(page.getByRole('dialog')).toContainText('KIVO_CODEX_ENABLED=false')
})

test('새 문서와 하위 폴더를 만들고 휴지통에서 복원한다', async ({ page }) => {
  await nav(page)
  await page.locator('.nav-main .new').click()
  await page.getByLabel('문서 제목').fill('계획서')
  await page.getByLabel('폴더', { exact: true }).fill('팀/일정')
  await button(page, '만들기').click()
  await page.getByLabel('마크다운 본문').fill('상세 기록')
  await button(page, '완료').click()
  await expect(page.locator('article p')).toHaveText('상세 기록')
  await button(page, '더 보기').click()
  await button(page, '휴지통으로 이동').click()
  await button(page, '이동').click()
  await expect(page.locator('main h1')).toHaveText('모든 문서')
  await nav(page)
  await button(page, '휴지통').click()
  await button(page, '복원').click()
  await expect(page.getByRole('status')).toContainText('계획서 문서를 복원했습니다.')
  expect(await readFile(join(dir, '팀', '일정', '계획서.md'), 'utf8')).toContain('상세 기록')
})

test('외부 편집 충돌 시 원본과 내 사본을 모두 남긴다', async ({ page }) => {
  await button(page, '편집').click()
  await page.getByLabel('마크다운 본문').fill('내가 편집한 본문')
  await writeFile(join(dir, '가이드.md'), '다른 기기의 본문')
  await button(page, '완료').click()
  await expect(page.getByRole('alert')).toContainText('변경')
  await button(page, '사본으로 저장').click()
  await expect(page.locator('article h1')).toContainText('사본')
  await expect(page.locator('article p')).toHaveText('내가 편집한 본문')
  expect(await readFile(join(dir, '가이드.md'), 'utf8')).toBe('다른 기기의 본문')
})

test('한 문서의 목차와 백링크, 그래프에서 이동하고 표에서 태그를 거른다', async ({ page }) => {
  const open = button(page, 'AI 질문 및 문서 정보')
  if (await open.isVisible()) await open.click()
  await button(page, '문서 정보').click()
  await expect(page.locator('.info')).toContainText('오늘 할 일')
  await expect(page.locator('.info')).toContainText('백링크')
  await button(page, '그래프 뷰 열기').click()
  await page.getByLabel('그래프 검색').fill('비공개')
  await expect(page.locator('.graph-canvas g')).toHaveCount(1)
  await expect(page.locator('.graph-canvas g')).not.toHaveAttribute('transform', /NaN/)
  await page.locator('.graph-canvas g').first().click()
  await expect(page.locator('article h1')).toHaveText('보관')
  await nav(page)
  await button(page, '모든 문서').click()
  await page.getByLabel('태그 필터').selectOption('팀')
  await expect(page.locator('main .list-row button')).toHaveCount(1)
  await expect(page.locator('main .list-row button')).toHaveText('회의록')
})
