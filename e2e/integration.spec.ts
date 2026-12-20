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
