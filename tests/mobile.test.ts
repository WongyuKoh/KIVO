import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isKivoManifest,
  isKivoSpaces,
  MobileServerError,
  normalizeServerUrl,
  probeServer,
  type ProbeGet,
  type ProbeResponse,
} from '../mobile/src/server.ts'
import { isKivoApp, safeExternalUrl } from '../src/platform.ts'

const manifest = { name: 'KIVO 문서함', short_name: 'KIVO', start_url: '/' }
const spaces = {
  spaces: [{ id: 'default', name: '내 문서함', kind: 'default' }],
  canPick: false,
}

function fakeGet(responses: Record<string, ProbeResponse | Error>): ProbeGet {
  return async (url) => {
    const response = responses[url]
    if (response instanceof Error) throw response
    if (!response) return { status: 404, data: 'not found' }
    return response
  }
}

test('모바일 서버 주소를 http/https 출처로 정규화하고 경로·계정·루프백을 거부한다', () => {
  assert.equal(normalizeServerUrl('192.168.0.10:4317'), 'http://192.168.0.10:4317')
  assert.equal(normalizeServerUrl('  HTTPS://Example.COM:443/  '), 'https://example.com')
  assert.equal(normalizeServerUrl('http://192.168.0.5:80'), 'http://192.168.0.5')
  assert.equal(normalizeServerUrl('http://[fe80::1]:4317'), 'http://[fe80::1]:4317')

  for (const value of [
    '',
    'ftp://192.168.0.5:4317',
    'http://user:pass@192.168.0.5:4317',
    'http://192.168.0.5:4317/docs',
    'http://192.168.0.5:4317/?x=1',
    'http://192.168.0.5:4317/#top',
    '//192.168.0.5:4317',
  ]) {
    assert.throws(
      () => normalizeServerUrl(value),
      (error: unknown) => error instanceof MobileServerError && error.code === 'invalid-url',
      value,
    )
  }

  for (const value of [
    'localhost:4317',
    '127.0.0.1:4317',
    '0.0.0.0:4317',
    'http://[::1]:4317',
    'http://[0:0:0:0:0:0:0:1]:4317',
    'http://[::ffff:127.0.0.1]:4317',
    'http://kivo.localhost:4317',
  ]) {
    assert.throws(
      () => normalizeServerUrl(value),
      (error: unknown) => error instanceof MobileServerError && error.code === 'loopback',
      value,
    )
  }
})

test('KIVO manifest와 문서함 API 응답만 서버로 인정한다', () => {
  assert.equal(isKivoManifest(manifest), true)
  assert.equal(isKivoManifest({ ...manifest, short_name: 'Other' }), false)
  assert.equal(isKivoManifest({ ...manifest, start_url: '/home' }), false)
  assert.equal(isKivoManifest(null), false)
  assert.equal(isKivoManifest([]), false)

  assert.equal(isKivoSpaces(spaces), true)
  assert.equal(isKivoSpaces({ ...spaces, spaces: [] }), false)
  assert.equal(isKivoSpaces({ ...spaces, canPick: 'no' }), false)
  assert.equal(isKivoSpaces({ ...spaces, spaces: [{ id: '', name: '내 문서함', kind: 'default' }] }), false)
  assert.equal(isKivoSpaces({ ...spaces, spaces: [{ id: 'x', name: '내 문서함', kind: 'other' }] }), false)
  assert.equal(isKivoSpaces(null), false)
})

test('서버 probe는 manifest와 spaces를 확인하고 보호된 서버의 401을 로그인 필요로 구분한다', async () => {
  const origin = 'http://192.168.0.10:4317'
  const requested: string[] = []
  const get: ProbeGet = async (url) => {
    requested.push(url)
    if (url.endsWith('/app.webmanifest')) return { status: 200, data: JSON.stringify(manifest) }
    if (url.endsWith('/api/spaces')) return { status: 200, data: spaces }
    return { status: 404, data: '' }
  }
  assert.deepEqual(await probeServer('192.168.0.10:4317', get), { origin, requiresLogin: false })
  assert.deepEqual(requested, [origin + '/app.webmanifest', origin + '/api/spaces'])

  const protectedServer = await probeServer(
    origin,
    fakeGet({
      [origin + '/app.webmanifest']: { status: 200, data: manifest },
      [origin + '/api/spaces']: { status: 401, data: { error: '문서함에 로그인해 주세요.' } },
    }),
  )
  assert.deepEqual(protectedServer, { origin, requiresLogin: true })
})

test('서버 probe는 비KIVO 응답·잘못된 API·네트워크 오류를 구분한다', async () => {
  const origin = 'https://kivo.example.test'
  const code = (expected: string) => (error: unknown) =>
    error instanceof MobileServerError && error.code === expected

  await assert.rejects(
    probeServer(
      origin,
      fakeGet({
        [origin + '/app.webmanifest']: { status: 200, data: { short_name: 'Other', start_url: '/' } },
      }),
    ),
    code('not-kivo'),
  )
  await assert.rejects(
    probeServer(origin, fakeGet({ [origin + '/app.webmanifest']: { status: 200, data: '{broken' } })),
    code('not-kivo'),
  )
  await assert.rejects(
    probeServer(origin, fakeGet({ [origin + '/app.webmanifest']: { status: 404, data: '' } })),
    code('manifest'),
  )
  await assert.rejects(
    probeServer(origin, fakeGet({ [origin + '/app.webmanifest']: new Error('offline') })),
    code('unreachable'),
  )
  await assert.rejects(
    probeServer(
      origin,
      fakeGet({
        [origin + '/app.webmanifest']: { status: 200, data: manifest },
        [origin + '/api/spaces']: new Error('reset'),
      }),
    ),
    code('unreachable'),
  )
  await assert.rejects(
    probeServer(
      origin,
      fakeGet({
        [origin + '/app.webmanifest']: { status: 200, data: manifest },
        [origin + '/api/spaces']: { status: 200, data: { spaces: [], canPick: false } },
      }),
    ),
    code('spaces'),
  )
  await assert.rejects(
    probeServer(
      origin,
      fakeGet({
        [origin + '/app.webmanifest']: { status: 200, data: manifest },
        [origin + '/api/spaces']: { status: 403, data: { error: 'forbidden' } },
      }),
    ),
    code('spaces'),
  )
})

test('앱 링크로 시스템에 넘길 수 있는 URL만 허용한다', () => {
  assert.equal(
    safeExternalUrl('https://example.test/a?b=1#c', 'http://192.168.0.10:4317/'),
    'https://example.test/a?b=1#c',
  )
  assert.equal(
    safeExternalUrl('/docs?x=1', 'http://192.168.0.10:4317/'),
    'http://192.168.0.10:4317/docs?x=1',
  )
  assert.equal(
    safeExternalUrl('mailto:hello@example.test', 'http://192.168.0.10:4317/'),
    'mailto:hello@example.test',
  )
  for (const value of [
    'javascript:alert(1)',
    'data:text/plain,hello',
    'file:///tmp/a',
    'mailto:',
    'https://user:pass@example.test/',
  ]) {
    assert.equal(safeExternalUrl(value, 'http://192.168.0.10:4317/'), undefined, value)
  }
})

test('일반 브라우저의 kivoApp 쿼리는 앱 모드로 취급하지 않고 KIVOApp UA에서만 활성화한다', (t) => {
  const keys = ['window', 'navigator', 'location', 'sessionStorage', 'document'] as const
  const original = new Map<string, PropertyDescriptor | undefined>()
  for (const key of keys) original.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  t.after(() => {
    for (const key of keys) {
      const descriptor = original.get(key)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  })

  function browser(options: { userAgent: string; search: string; saved?: string; desktop?: boolean }) {
    const classes = new Set<string>()
    const storage = new Map<string, string>(options.saved ? [['kivo.app-mode', options.saved]] : [])
    Object.defineProperty(globalThis, 'window', {
      value: options.desktop ? { kivoDesktop: true } : {},
      configurable: true,
    })
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: options.userAgent },
      configurable: true,
    })
    Object.defineProperty(globalThis, 'location', {
      value: { search: options.search },
      configurable: true,
    })
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      configurable: true,
    })
    Object.defineProperty(globalThis, 'document', {
      value: { documentElement: { classList: { add: (name: string) => classes.add(name) } } },
      configurable: true,
    })
    return { classes, storage }
  }

  browser({ userAgent: 'Mozilla/5.0 Safari', search: '?kivoApp=1' })
  assert.equal(isKivoApp(), false)

  const app = browser({ userAgent: 'Mozilla/5.0 KIVOApp', search: '?kivoApp=1' })
  assert.equal(isKivoApp(), true)
  assert.equal(app.storage.get('kivo.app-mode'), '1')
  assert.equal(app.classes.has('kivo-app'), true)

  browser({ userAgent: 'Mozilla/5.0 KIVOApp', search: '', saved: '1' })
  assert.equal(isKivoApp(), true)

  browser({ userAgent: 'Mozilla/5.0 KIVOApp', search: '?kivoApp=1', desktop: true })
  assert.equal(isKivoApp(), false)
})
