export const SERVER_STORAGE_KEY = 'kivo.mobile.server'

export type ProbeResponse = { status: number; data?: unknown }
export type ProbeGet = (url: string) => Promise<ProbeResponse>
export type ProbeResult = { origin: string; requiresLogin: boolean }
export type MobileServerErrorCode =
  | 'invalid-url'
  | 'loopback'
  | 'unreachable'
  | 'manifest'
  | 'not-kivo'
  | 'spaces'

export class MobileServerError extends Error {
  readonly code: MobileServerErrorCode

  constructor(code: MobileServerErrorCode, message: string) {
    super(message)
    this.name = 'MobileServerError'
    this.code = code
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function loopback(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host === '::' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:0' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '::ffff:127.0.0.1' ||
    host === '::ffff:7f00:1'
  )
}

export function normalizeServerUrl(input: string): string {
  const raw = input.trim()
  if (!raw) throw new MobileServerError('invalid-url', 'KIVO 서버 주소를 입력하세요.')
  if (raw.startsWith('//'))
    throw new MobileServerError('invalid-url', 'http:// 또는 https://로 시작하는 주소를 입력하세요.')

  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new MobileServerError(
      'invalid-url',
      '올바른 서버 주소를 입력하세요. 예: http://192.168.0.10:4317',
    )
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new MobileServerError('invalid-url', 'http:// 또는 https:// 주소만 사용할 수 있습니다.')
  if (url.username || url.password)
    throw new MobileServerError('invalid-url', '사용자 이름이나 비밀번호가 포함된 주소는 사용할 수 없습니다.')
  if (
    raw.includes('?') ||
    raw.includes('#') ||
    (url.pathname !== '/' && url.pathname !== '')
  )
    throw new MobileServerError(
      'invalid-url',
      '서버 주소에는 경로나 쿼리를 넣지 말고 호스트와 포트까지만 입력하세요.',
    )
  if (!url.hostname) throw new MobileServerError('invalid-url', '서버 주소를 확인해 주세요.')
  if (loopback(url.hostname))
    throw new MobileServerError(
      'loopback',
      '휴대폰에서는 localhost나 127.0.0.1 대신 컴퓨터의 LAN 주소를 입력하세요. Android 에뮬레이터는 10.0.2.2를 사용할 수 있습니다.',
    )

  return url.origin
}

export function isKivoManifest(value: unknown): boolean {
  return record(value) && value.short_name === 'KIVO' && value.start_url === '/'
}

export function isKivoSpaces(value: unknown): boolean {
  if (!record(value) || typeof value.canPick !== 'boolean' || !Array.isArray(value.spaces)) return false
  if (!value.spaces.length) return false
  return value.spaces.every(
    (space) =>
      record(space) &&
      typeof space.id === 'string' &&
      space.id.length > 0 &&
      typeof space.name === 'string' &&
      space.name.length > 0 &&
      ['default', 'local', 'obsidian'].includes(String(space.kind)),
  )
}

function json(data: unknown): unknown {
  if (typeof data !== 'string') return data
  try {
    return JSON.parse(data.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

export async function probeServer(input: string, get: ProbeGet): Promise<ProbeResult> {
  const origin = normalizeServerUrl(input)

  let manifestResponse: ProbeResponse
  try {
    manifestResponse = await get(origin + '/app.webmanifest')
  } catch {
    throw new MobileServerError(
      'unreachable',
      '서버에 연결할 수 없습니다. 같은 Wi-Fi인지, 주소와 포트가 맞는지 확인하세요.',
    )
  }

  if (manifestResponse.status !== 200)
    throw new MobileServerError(
      'manifest',
      manifestResponse.status === 404
        ? '이 주소에서 KIVO 앱 정보를 찾을 수 없습니다. KIVO 서버 주소와 포트를 확인하세요.'
        : `KIVO 서버가 올바르게 응답하지 않습니다. (HTTP ${manifestResponse.status})`,
    )
  if (!isKivoManifest(json(manifestResponse.data)))
    throw new MobileServerError('not-kivo', '이 서버는 KIVO 문서함 서버가 아닙니다.')

  let spacesResponse: ProbeResponse
  try {
    spacesResponse = await get(origin + '/api/spaces')
  } catch {
    throw new MobileServerError('unreachable', 'KIVO 서버 연결이 중간에 끊겼습니다. 다시 시도해 주세요.')
  }

  if (spacesResponse.status === 401) return { origin, requiresLogin: true }
  if (spacesResponse.status === 200 && isKivoSpaces(json(spacesResponse.data)))
    return { origin, requiresLogin: false }

  throw new MobileServerError(
    'spaces',
    `KIVO 문서함 API를 확인할 수 없습니다. 주소와 서버 상태를 확인하세요.${
      spacesResponse.status === 200 ? '' : ` (HTTP ${spacesResponse.status})`
    }`,
  )
}
