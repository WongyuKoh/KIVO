import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core'
import {
  normalizeServerUrl,
  probeServer,
  SERVER_STORAGE_KEY,
  type ProbeGet,
} from './server'

interface KivoMobilePlugin {
  setServer(options: { origin: string }): Promise<void>
}

const KivoMobile = registerPlugin<KivoMobilePlugin>('KivoMobile', {
  web: () => ({
    setServer: async () => undefined,
  }),
})

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`Missing element: ${id}`)
  return found as T
}

const form = element<HTMLFormElement>('connect-form')
const input = element<HTMLInputElement>('server-input')
const button = element<HTMLButtonElement>('connect-button')
const buttonLabel = element<HTMLSpanElement>('connect-label')
const status = element<HTMLParagraphElement>('status')

type StatusKind = 'idle' | 'loading' | 'info' | 'error'

function setStatus(message: string, kind: StatusKind) {
  status.textContent = message
  status.className = 'status ' + kind
  status.hidden = !message
  status.setAttribute('role', kind === 'error' ? 'alert' : 'status')
}

let busy = false

function setBusy(value: boolean, label = '연결하고 열기') {
  busy = value
  input.disabled = value
  button.disabled = value
  form.setAttribute('aria-busy', String(value))
  button.classList.toggle('busy', value)
  buttonLabel.textContent = label
}

function readSaved(): string {
  try {
    return localStorage.getItem(SERVER_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeSaved(origin: string) {
  try {
    localStorage.setItem(SERVER_STORAGE_KEY, origin)
  } catch {
    // Native preferences still keep the validated origin for WebView navigation.
  }
}

const nativeGet: ProbeGet = async (url) => {
  if (Capacitor.isNativePlatform()) {
    const response = await CapacitorHttp.get({
      url,
      headers: {
        Accept: 'application/json, application/manifest+json;q=0.9, */*;q=0.1',
      },
      responseType: 'text',
      connectTimeout: 6000,
      readTimeout: 6000,
    })
    return { status: response.status, data: response.data }
  }

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json, application/manifest+json;q=0.9, */*;q=0.1',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
  })
  return { status: response.status, data: await response.text() }
}

async function connect(raw: string) {
  if (busy) return
  setBusy(true, '서버 확인 중…')
  setStatus('KIVO 서버를 확인하는 중…', 'loading')
  let opened = false
  try {
    const origin = normalizeServerUrl(raw)
    input.value = origin
    await probeServer(origin, nativeGet)
    await KivoMobile.setServer({ origin })
    writeSaved(origin)
    setStatus('KIVO 서버를 확인했습니다. 문서함을 여는 중…', 'loading')
    opened = true
    location.replace(origin + '/?kivoApp=1')
  } catch (error) {
    setStatus(
      error instanceof Error ? error.message : '서버에 연결하지 못했습니다. 다시 시도해 주세요.',
      'error',
    )
  } finally {
    if (!opened) setBusy(false)
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault()
  void connect(input.value)
})

const saved = readSaved()
const changing = new URLSearchParams(location.search).has('change')
if (saved) input.value = saved

if (saved && !changing) {
  void connect(saved)
} else if (saved && changing) {
  setStatus('연결 서버를 바꿀 수 있습니다. 기존 주소를 유지하거나 새 주소를 입력하세요.', 'info')
} else {
  setStatus('', 'idle')
}
