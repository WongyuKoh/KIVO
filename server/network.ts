import { networkInterfaces } from 'node:os'

// Bind one private address only when mobile access was explicitly requested.
export function privateAddress(interfaces = networkInterfaces()) {
  const addresses = Object.entries(interfaces)
    .sort(([a], [b]) => Number(/^en|^wl/.test(b)) - Number(/^en|^wl/.test(a)))
    .flatMap(([, entries]) => entries ?? [])
  const match = addresses.find(
    (entry) =>
      entry.family === 'IPv4' &&
      !entry.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address),
  )
  if (!match) throw new Error('사설 네트워크의 IPv4 주소를 찾지 못했습니다. Wi-Fi 연결을 확인하세요.')
  return match.address
}
