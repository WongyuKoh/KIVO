const APP_MODE_KEY = 'kivo.app-mode'
const APP_UA_MARKER = 'KIVOApp'
let installedCleanup: (() => void) | undefined

type DesktopWindow = Window & { kivoDesktop?: boolean }

export function isKivoApp(): boolean {
  if (typeof window === 'undefined' || (window as DesktopWindow).kivoDesktop === true) return false
  if (!navigator.userAgent.includes(APP_UA_MARKER)) return false

  const flagged = new URLSearchParams(location.search).get('kivoApp') === '1'
  let active = flagged
  try {
    if (flagged) sessionStorage.setItem(APP_MODE_KEY, '1')
    active = flagged || sessionStorage.getItem(APP_MODE_KEY) === '1'
  } catch {
    // Query flag remains sufficient when sessionStorage is unavailable.
  }
  if (active && typeof document !== 'undefined') document.documentElement.classList.add('kivo-app')
  return active
}

export function safeExternalUrl(href: string, base = location.href): string | undefined {
  let url: URL
  try {
    url = new URL(href, base)
  } catch {
    return undefined
  }
  if (url.protocol === 'mailto:') return url.pathname ? url.href : undefined
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (!url.hostname || url.username || url.password) return undefined
  return url.href
}

export function openExternal(href: string): boolean {
  if (!isKivoApp()) return false
  const url = safeExternalUrl(href)
  if (!url) return false
  location.href = 'kivo://open?url=' + encodeURIComponent(url)
  return true
}

export function changeKivoServer(): boolean {
  if (!isKivoApp()) return false
  location.href = 'kivo://connect'
  return true
}

export function installAppLinkHandler(): () => void {
  if (!isKivoApp()) return () => undefined
  if (installedCleanup) return installedCleanup

  const onClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return

    const target = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(target instanceof HTMLAnchorElement) || target.hasAttribute('download')) return
    const raw = target.getAttribute('href')
    if (!raw || raw.startsWith('#')) return

    let url: URL
    try {
      url = new URL(target.href, location.href)
    } catch {
      return
    }

    if (url.protocol === 'mailto:') {
      if (openExternal(url.href)) event.preventDefault()
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return

    if (url.origin !== location.origin) {
      if (openExternal(url.href)) event.preventDefault()
      return
    }

    if ((target.getAttribute('target') ?? '').toLowerCase() === '_blank') {
      event.preventDefault()
      location.assign(url.href)
    }
  }

  const originalOpen = window.open
  const replacement: typeof window.open = function (url?: string | URL): Window | null {
    if (url === undefined || url === null || String(url).trim() === '') return null
    let resolved: URL
    try {
      resolved = new URL(String(url), location.href)
    } catch {
      return null
    }
    if (resolved.protocol === 'mailto:') {
      openExternal(resolved.href)
      return null
    }
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      if (resolved.origin !== location.origin) {
        openExternal(resolved.href)
        return null
      }
      location.assign(resolved.href)
      return null
    }
    return null
  }

  document.addEventListener('click', onClick, false)
  window.open = replacement
  installedCleanup = () => {
    document.removeEventListener('click', onClick, false)
    window.open = originalOpen
    installedCleanup = undefined
  }
  return installedCleanup
}
