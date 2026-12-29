import { expect, test, type Page } from '@playwright/test'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app'
import { Vault } from '../server/vault'
import { fakeCli } from '../tests/fakeCli'

let dir: string, origin: string, server: Server
let external: string[]
const pixel = {
  contentType: 'image/gif',
  body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
}

test.beforeEach(async ({ context }) => {
  dir = await mkdtemp(join(tmpdir(), 'kivo-reader-'))
  await fakeCli(dir)
  server = createServer(createApp(new Vault(dir), ''))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  origin = 'http://127.0.0.1:' + address.port
  external = []
  await context.route(
    (url) => url.origin !== origin,
    async (route) => {
      const request = route.request()
      external.push(request.url())
      if (request.resourceType() === 'image') return route.fulfill(pixel)
      if (request.resourceType() === 'document')
        return route.fulfill({ contentType: 'text/html', body: '모의 영상' })
      return route.abort()
    },
  )
})

test.afterEach(async () => {
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
})

async function read(page: Page, body: string) {
  await writeFile(join(dir, 'KIVO 사용 가이드.md'), body)
  await page.goto(origin, { waitUntil: 'domcontentloaded' })
  const reader = page.locator('article .md-reader')
  await expect(reader).toBeVisible()
  return reader
}

test('인라인·블록 수식과 코드를 구분하고 강조 표시를 제외한 코드 원문을 복사한다', async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value
        },
      },
    })
  })
  const code = 'const 원문 = "[[문서]] $x$ ![[숨김.png]]"\n  console.log(원문)'
  const reader = await read(
    page,
    [
      '## 수식',
      '길이는 $a^2 + b^2$입니다.',
      '$$\\frac{a}{b}$$',
      '$$\n' + 'x+'.repeat(40) + 'y\n$$',
      '`$y$ [[그대로]]`',
      '```js\n' + code + '\n```',
      '- [ ] 검토',
    ].join('\n\n'),
  )
  await expect(reader.locator('.katex')).toHaveCount(3)
  await expect(reader.locator('.katex-display')).toHaveCount(2)
  await expect(reader.locator('h2')).toHaveAttribute('id', 'section-0')
  await expect(reader.locator('p code')).toHaveText('$y$ [[그대로]]')
  await expect(reader.locator('img,a')).toHaveCount(0)
  await expect(reader.locator('pre code.language-js .hljs-keyword')).toHaveText('const')
  await reader.getByRole('button', { name: '코드 복사' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-copied', code)
  await expect(reader.getByRole('button', { name: '복사됨' })).toBeVisible()
  await reader.getByRole('checkbox', { name: '검토' }).check()
  await expect.poll(() => readFile(join(dir, 'KIVO 사용 가이드.md'), 'utf8')).toContain('- [x] 검토')
  expect(await reader.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('일반 링크와 자동 링크는 새 탭에서, 위키 링크와 .md 링크는 문서함에서 연다', async ({ page }) => {
  await writeFile(join(dir, '회의 자료.md'), '[[KIVO 사용 가이드|처음으로]]')
  const reader = await read(
    page,
    [
      '[설명](https://example.invalid/doc.md) https://example.invalid/path',
      '[[회의 자료|회의록]] [회의로 이동](회의%20자료.md)',
    ].join('\n\n'),
  )
  const links = reader.getByRole('link')
  await expect(links).toHaveCount(4)
  await expect(links.first()).toHaveAttribute('target', '_blank')
  await expect(links.first()).toHaveAttribute('rel', /noreferrer/)
  await expect(links.nth(1)).toHaveAttribute('href', 'https://example.invalid/path')
  for (const name of ['회의록', '회의로 이동']) {
    await reader.getByRole('link', { name }).click()
    await expect(page.locator('article h1')).toHaveText('회의 자료')
    await reader.getByRole('link', { name: '처음으로' }).click()
  }
  expect(external).toEqual([])
})

test('문서함 경로를 한 번만 인코딩하고 영상이 느리거나 실패하면 다시 시도할 수 있다', async ({
  page,
}) => {
  await page.clock.install()
  await page.route('**/api/media?*', (route) => {
    // Keep the metadata request pending to exercise mobile playback controls.
    if (route.request().url().endsWith('.mp4')) return
    return route.fulfill(pixel)
  })
  const reader = await read(
    page,
    [
      '![원본](./그림%20모음/한글%2520파일.PNG "원래 제목")',
      '![괄호](그림 모음/사진 (1).jpg "공백 포함")',
      '![[내 사진.webp]]',
      '![[하위/수업 영상.mp4|수업]]',
    ].join('\n\n'),
  )
  const path = (value: string) => '/api/media?' + new URLSearchParams({ path: value })
  const original = reader.getByAltText('원본')
  await expect(original).toHaveAttribute('src', path('그림 모음/한글%20파일.PNG'))
  await expect(original).toHaveAttribute('title', '원래 제목')
  await expect(reader.getByAltText('괄호')).toHaveAttribute('src', path('그림 모음/사진 (1).jpg'))
  await expect(reader.getByAltText('괄호')).toHaveAttribute('title', '공백 포함')
  await expect(reader.getByAltText('내 사진.webp')).toHaveAttribute('src', path('내 사진.webp'))
  const video = reader.locator('video[controls][playsinline]')
  await expect(video).toHaveAttribute('src', path('하위/수업 영상.mp4'))
  await page.clock.fastForward(8500)
  const status = reader.locator('.md-video').getByRole('status')
  await expect(status).toContainText('불러오는 중')
  await expect(video).toBeVisible()
  await video.dispatchEvent('loadedmetadata')
  await expect(status).toHaveCount(0)
  await video.dispatchEvent('error')
  await expect(status).toContainText('불러오지 못했습니다')
  await status.getByRole('button', { name: '다시 시도' }).click()
  await expect(video).toBeVisible()
  expect(external).toEqual([])
})

test('원시 HTML과 위험한 URL, 문서함 밖 경로, 잘못된 YouTube ID를 실행하지 않는다', async ({ page }) => {
  const reader = await read(
    page,
    [
      '<script>document.title="실행됨"</script>',
      '<img src="https://example.invalid/track" onerror="alert(1)">',
      '[위험](javascript:alert%281%29) [데이터](data:text/html,abc) [파일](file:///private/notes.md)',
      '![원격](http://example.invalid/a.mp4) ![추적](//example.invalid/t.png)',
      '![탈출](%2e%2e/private.png) ![[../../비밀.mp4]] ![로컬](file:///temp.png)',
      '![오류](https://www.youtube.com/watch?v=abc%2Fevil) ![오류](https://youtu.be/tooshort)',
      '$\\href{javascript:alert(1)}{링크}$',
    ].join('\n\n'),
  )
  await expect(reader.locator('script, img, video, iframe, a, button')).toHaveCount(0)
  await expect(page).not.toHaveTitle('실행됨')
  expect(external).toEqual([])
})

test.describe('외부 미디어', () => {
  // Test the reader's consent check independently of the server's CSP. All origins are intercepted above.
  test.use({ bypassCSP: true })
  test('누른 항목만 불러오고 YouTube는 검증한 ID로만 프레임을 만든다', async ({ page }) => {
    const reader = await read(
      page,
      [
        '![이미지](https://images.invalid/a.jpg)',
        '![[https://video.invalid/movie.webm?x=1|동영상]]',
        '![강의](https://www.youtube.com/watch?v=AbCd_123-45&autoplay=1)',
      ].join('\n\n'),
    )
    await expect(reader.getByRole('button')).toHaveCount(3)
    await expect(reader.locator('img,video,iframe')).toHaveCount(0)
    expect(external).toEqual([])
    await reader.getByRole('button', { name: /images.invalid/ }).click()
    await expect(reader.getByAltText('이미지')).toBeVisible()
    await expect.poll(() => external).toEqual(['https://images.invalid/a.jpg'])
    await reader.getByRole('button', { name: /YouTube/ }).click()
    const embed = 'https://www.youtube-nocookie.com/embed/AbCd_123-45'
    await expect(reader.locator('iframe')).toHaveAttribute('src', embed)
    await expect.poll(() => external).toContain(embed)
    await expect(reader.locator('video')).toHaveCount(0)
    await reader.getByRole('button', { name: /video.invalid/ }).click()
    await expect.poll(() => external).toContain('https://video.invalid/movie.webm?x=1')
  })
})
