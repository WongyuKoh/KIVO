import assert from 'node:assert/strict'
import { once } from 'node:events'
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../server/app.ts'
import { Vault } from '../server/vault.ts'

process.env.KIVO_CODEX_ENABLED = 'false'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
)
const mp4 = Buffer.from(
  '000000206674797069736f6d0000020069736f6d69736f32617663316d70343100000008667265650000000c6d64617401020304',
  'hex',
)
const uploadHeaders = { 'Content-Type': 'application/octet-stream', 'X-Kivo-Upload': '1' }

async function server(t: TestContext, password = '') {
  const dir = await mkdtemp(join(tmpdir(), 'kivo-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'vault')
  await mkdir(root)
  const http = createApp(new Vault(root), password).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(async () => {
    http.close()
    http.closeAllConnections()
    await once(http, 'close')
  })
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const api = 'http://127.0.0.1:' + address.port + '/api/'
  const media = api + 'media?'
  const read = (path: string, init?: RequestInit) => fetch(media + new URLSearchParams({ path }), init)
  const upload = (name: string, body = png, headers: Record<string, string> = {}) =>
    fetch(media + new URLSearchParams({ name }), {
      method: 'POST',
      headers: { ...uploadHeaders, ...headers },
      body,
    })
  return { root, dir, api, media, upload, read }
}

test('보호된 문서함의 조회·범위 요청·업로드는 로그인 세션이 필요하다', async (t) => {
  const password = 'media-test-password'
  const { root, api, read, upload } = await server(t, password)
  const path = '사진.png'
  await writeFile(join(root, path), png)
  assert.equal((await read(path)).status, 401)
  assert.equal((await read(path, { method: 'HEAD' })).status, 401)
  assert.equal((await read(path, { headers: { Range: 'bytes=0-1' } })).status, 401)
  assert.equal((await upload(path)).status, 401)
  assert.equal((await readdir(root)).length, 1)
  const login = await fetch(api + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const headers = { cookie }
  assert.equal((await read(path, { headers })).status, 200)
  assert.equal((await upload(path, png, { cookie, Origin: new URL(api).origin })).status, 201)
  await fetch(api + 'logout', {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal((await read(path, { headers })).status, 401)
  assert.equal((await upload(path, png, headers)).status, 401)
})

test('업로드에만 전용 헤더와 원본 바이트를 허용하고 다른 사이트와 외부 호스트는 거절한다', async (t) => {
  const { root, media, api, upload } = await server(t)
  const url = media + 'name=a.png'
  const headers = { 'Content-Type': 'application/octet-stream' }
  assert.equal((await fetch(url, { method: 'POST', headers, body: png })).status, 403)
  assert.equal((await upload('a.png', png, { 'X-Kivo-Upload': '0' })).status, 403)
  assert.equal((await upload('a.png', png, { 'Content-Type': 'application/json' })).status, 403)
  assert.equal((await upload('a.png', png, { Origin: 'https://example.com' })).status, 403)
  assert.equal(
    (await fetch(api + 'notes', { method: 'POST', headers: uploadHeaders, body: png })).status,
    403,
  )
  const external = request(url, { method: 'POST', headers: { ...uploadHeaders, Host: 'example.com' } })
  external.end(png)
  const [response] = await once(external, 'response')
  response.resume()
  assert.equal(response.statusCode, 403)
  assert.deepEqual(await readdir(root), [])
})

test('문서함 상대 경로를 한 번만 디코딩하고 원본과 미디어 전용 응답 헤더를 보낸다', async (t) => {
  const { root, read } = await server(t)
  const path = '이미지/한 글+%2F#&.PNG'
  await mkdir(join(root, '이미지'))
  await writeFile(join(root, path), png)
  const response = await read(path)
  assert.equal(response.status, 200)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
  const headers = response.headers
  assert.equal(headers.get('content-type'), 'image/png')
  assert.equal(headers.get('content-length'), String(png.length))
  assert.equal(headers.get('cache-control'), 'no-store')
  assert.equal(headers.get('x-content-type-options'), 'nosniff')
  const csp = headers.get('content-security-policy')!.split('; ')
  assert.ok(csp.includes("img-src 'self' data: https:"))
  assert.ok(csp.includes("media-src 'self' https:"))
  assert.ok(csp.includes('frame-src https://www.youtube-nocookie.com'))
  assert.ok(csp.includes("object-src 'none'"))
  const head = await read(path, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(png.length))
  assert.equal((await head.arrayBuffer()).byteLength, 0)
})

test('동영상의 단일 바이트 구간·끝 생략·접미 구간과 HEAD에 응답하고 잘못된 범위는 416을 보낸다', async (t) => {
  const { root, read } = await server(t)
  const path = 'video.mp4'
  await writeFile(join(root, path), mp4)
  const size = mp4.length
  for (const [range, start, end] of [
    ['bytes=0-1', 0, 1],
    ['bytes=10-19', 10, 19],
    ['bytes=4-', 4, size - 1],
    ['bytes=-4', size - 4, size - 1],
    ['bytes=10-1000', 10, size - 1],
    ['bytes=-1000', 0, size - 1],
  ] as const) {
    for (const method of ['GET', 'HEAD']) {
      const res = await read(path, { method, headers: { range } })
      assert.equal(res.status, 206)
      assert.equal(res.headers.get('accept-ranges'), 'bytes')
      assert.equal(res.headers.get('content-range'), `bytes ${start}-${end}/${size}`)
      assert.equal(res.headers.get('content-type'), 'video/mp4')
      assert.equal(res.headers.get('content-length'), String(end - start + 1))
      const body = Buffer.from(await res.arrayBuffer())
      assert.deepEqual(body, method === 'HEAD' ? Buffer.alloc(0) : mp4.subarray(start, end + 1))
    }
  }
  for (const range of [
    `bytes=${size}-`,
    'bytes=5-4',
    'bytes=-0',
    'bytes=-',
    'bytes=1-3,6-8',
    'bytes=a-b',
  ]) {
    const res = await read(path, { headers: { range } })
    assert.equal(res.status, 416)
    assert.equal(res.headers.get('content-range'), `bytes */${size}`)
    assert.equal((await res.arrayBuffer()).byteLength, 0)
  }
})

test('숨김·상위·절대 경로와 링크를 거부하며 마크다운이나 위장한 문서의 내용을 노출하지 않는다', async (t) => {
  const { root, dir, media, read, upload } = await server(t)
  await writeFile(join(dir, 'outside.png'), png)
  await mkdir(join(root, '.trash'))
  await writeFile(join(root, '.trash', 'a.png'), png)
  await writeFile(join(root, '.a.png'), png)
  await symlink(dir, join(root, 'alias'), 'dir')
  await symlink(join(dir, 'outside.png'), join(root, 'link.png'), 'file')
  await link(join(dir, 'outside.png'), join(root, 'hard.png'))
  for (const path of ['memo.md', 'memo.png', 'memo.svg', 'memo.html']) {
    await writeFile(join(root, path), '비공개 문서 내용')
    const response = await read(path, { headers: { Range: 'bytes=0-' } })
    assert.equal(response.status, 415)
    assert.doesNotMatch(await response.text(), /비공개/)
  }
  for (const path of [
    '../outside.png',
    '/outside.png',
    'C:/outside.png',
    '..\\outside.png',
    'a//b.png',
    './a.png',
    '.trash/a.png',
    '.a.png',
    'a/../b.png',
    'a\0.png',
    'alias/outside.png',
    'link.png',
    'hard.png',
  ]) {
    assert.ok([400, 404].includes((await read(path)).status), path)
  }
  assert.equal((await read('missing.png')).status, 404)
  assert.equal((await fetch(media + 'path=a.png&path=b.png')).status, 400)
  await symlink(dir, join(root, 'attachments'), 'dir')
  assert.equal((await upload('photo.png')).status, 400)
  assert.deepEqual((await readdir(dir)).sort(), ['outside.png', 'vault'])
  assert.ok((await readdir(root)).every((name) => !name.endsWith('.tmp')))
  await rename(root, join(dir, 'moved'))
  await symlink(dir, root, 'dir')
  assert.equal((await read('outside.png')).status, 400)
  assert.equal((await upload('photo.png')).status, 400)
})

test('확장자와 실제 파일 형식이 다르거나 업로드 이름이 경로이면 저장하지 않는다', async (t) => {
  const { root, upload } = await server(t)
  for (const name of ['../a.png', '/a.png', 'a/b.png', 'a\\b.png', '.a.png', '', 'a\0.png']) {
    assert.equal((await upload(name)).status, 400, name)
  }
  for (const [name, body] of [
    ['a.html', png],
    ['a.svg', png],
    ['a.md', png],
    ['a.JPG', png],
    ['a.mp4', png],
    ['a.avif', mp4],
    ['a.mov', mp4],
    ['a.png', Buffer.from('<svg onload="alert(0)"/>')],
    ['a.gif', Buffer.from('GIF89a<script>alert(0)</script>')],
    ['a.webm', Buffer.from('html')],
    ['a.png', Buffer.alloc(0)],
    ['a.png', png.subarray(0, 8)],
  ] as const) {
    assert.equal((await upload(name, body)).status, 415, name)
  }
  assert.deepEqual(await readdir(root), [])
})

test('허용된 형식은 공백 없는 고유 경로에 저장하고 다시 읽어도 형식과 바이트를 보존한다', async (t) => {
  const { root, upload, read } = await server(t)
  const dir = join(root, 'attachments')
  await mkdir(dir)
  await writeFile(join(dir, '원본 사진.png'), '기존 파일')
  // 컨테이너 판별에 사용하는 최소 헤더와 테스트용 바이트.
  const jpg = Buffer.from('ffd8ffe000104a46494600010200000100010000ffd9', 'hex')
  const samples: [string, string, Buffer<ArrayBuffer>][] = [
    ['png', 'image/png', png],
    ['png', 'image/png', png],
    ['jpg', 'image/jpeg', jpg],
    ['jpeg', 'image/jpeg', jpg],
    ['gif', 'image/gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')],
    [
      'webp',
      'image/webp',
      Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64'),
    ],
    [
      'avif',
      'image/avif',
      Buffer.from('00000018667479706d69663100000000617669666d696631000000086d657461', 'hex'),
    ],
    ['mp4', 'video/mp4', mp4],
    ['m4v', 'video/mp4', Buffer.from('00000014667479704d3456200000020069736f6d000000086d646174', 'hex')],
    [
      'mov',
      'video/quicktime',
      Buffer.from('00000014667479707174202000000200717420200000000877696465', 'hex'),
    ],
    [
      'webm',
      'video/webm',
      Buffer.from(
        '1a45dfa39f4286810142f7810142f2810442f381084282847765626d428781024285810218538067',
        'hex',
      ),
    ],
    [
      'ogv',
      'video/ogg',
      Buffer.from(
        '4f67675300020000000000000000f1c071bd00000000e05f0ba6011a4f56503830010100004000400000010000010000000200000001',
        'hex',
      ),
    ],
  ]
  const paths = new Set<string>()
  for (const [ext, type, data] of samples) {
    const response = await upload('원본 사진.' + ext.toUpperCase(), data)
    assert.equal(response.status, 201, ext)
    const { path } = await response.json()
    assert.match(path, /^attachments\/[a-zA-Z0-9_-]+\.[a-z0-9]+$/)
    assert.ok(path.endsWith('.' + ext))
    paths.add(path)
    assert.deepEqual(await readFile(join(root, path)), data)
    const stored = await read(path)
    assert.equal(stored.status, 200)
    assert.equal(stored.headers.get('content-type'), type)
    assert.deepEqual(Buffer.from(await stored.arrayBuffer()), data)
  }
  assert.equal(paths.size, samples.length)
  assert.equal(await readFile(join(dir, '원본 사진.png'), 'utf8'), '기존 파일')
  assert.deepEqual(await readdir(root), ['attachments'])
})

test('100 MiB까지 저장하며 크기 헤더가 없어도 초과 파일을 정리한다', async (t) => {
  const { root, media } = await server(t)
  const url = media + 'name=large.mp4'
  const limit = 100 * 1024 * 1024
  const oversized = request(url, {
    method: 'POST',
    headers: { ...uploadHeaders, 'Content-Length': limit + 1, Connection: 'close' },
  })
  oversized.flushHeaders()
  const [rejected] = await once(oversized, 'response')
  rejected.resume()
  assert.equal(rejected.statusCode, 413)
  oversized.destroy()
  const block = Buffer.alloc(1024 * 1024)
  const send = (size: number) => {
    const header = Buffer.from(mp4)
    header.writeUInt32BE(size - 40, 40)
    let left = size - header.length
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(header)
      },
      pull(controller) {
        const chunk = block.subarray(0, left)
        controller.enqueue(chunk)
        left -= chunk.length
        if (!left) controller.close()
      },
    })
    const init = { method: 'POST', headers: uploadHeaders, body, duplex: 'half' }
    return fetch(url, init)
  }
  const saved = await send(limit)
  assert.equal(saved.status, 201)
  const { path } = await saved.json()
  assert.equal((await stat(join(root, path))).size, limit)
  assert.equal((await send(limit + 1)).status, 413)
  assert.deepEqual(await readdir(root), ['attachments'])
  assert.equal((await readdir(join(root, 'attachments'))).length, 1)
})

async function waitForFiles(root: string, count: number) {
  for (let i = 0; i < 100; i++) {
    const files = await readdir(root)
    if (files.length === count) return files
    await delay(10)
  }
  assert.fail('업로드 파일이 정해진 시간 안에 변경되지 않았습니다.')
}

test('전송 중 연결을 끊으면 부분 파일을 게시하지 않고 임시 파일도 지운다', async (t) => {
  const { root, media } = await server(t)
  const req = request(media + 'name=partial.png', { method: 'POST', headers: uploadHeaders })
  const result = once(req, 'response')
  req.write(png)
  const [pending] = await waitForFiles(root, 1)
  assert.match(pending, /^\..*\.tmp$/)
  req.destroy()
  await assert.rejects(result, { code: 'ECONNRESET' })
  await waitForFiles(root, 0)
})

test('업로드 도중 같은 이름의 파일이 생기면 기존 파일을 그대로 둔다', async (t) => {
  const { root, media } = await server(t)
  const req = request(media + 'name=photo.png', { method: 'POST', headers: uploadHeaders })
  const result = once(req, 'response')
  req.write(png)
  const [pending] = await waitForFiles(root, 1)
  const id = /^\.kivo-([a-f0-9]+)\.tmp$/.exec(pending)![1]
  const dir = join(root, 'attachments')
  const path = join(dir, id + '.png')
  await mkdir(dir)
  await writeFile(path, '기존 파일')
  req.end()
  const [response] = await result
  response.resume()
  assert.equal(response.statusCode, 409)
  assert.equal(await readFile(path, 'utf8'), '기존 파일')
  assert.deepEqual(await readdir(root), ['attachments'])
})
