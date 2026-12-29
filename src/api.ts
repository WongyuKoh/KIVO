export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export function apiUrl(path: string) {
  const url = new URL('/api/' + path, location.origin)
  const space = new URLSearchParams(location.search).get('space')
  if (space !== null && !url.searchParams.has('space')) url.searchParams.set('space', space)
  return url.pathname + url.search
}
export async function request<T>(
  path: string,
  data?: unknown,
  method = data ? 'POST' : 'GET',
): Promise<T> {
  let response
  try {
    response = await fetch(apiUrl(path), {
      method,
      headers: data ? { 'Content-Type': 'application/json' } : {},
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(
        path === 'ask'
          ? 135_000
          : path.startsWith('notion/')
            ? 45_000
            : path === 'folder' || path === 'mounts/select'
              ? 120_000
              : 20_000,
      ),
    })
  } catch {
    throw new ApiError(0, '서버에 연결할 수 없습니다. 연결 상태를 확인하고 다시 시도하세요.')
  }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new ApiError(response.status, error.error || '요청에 실패했습니다.')
  }
  return response.json()
}
export const errorText = (err: unknown) =>
  err instanceof Error ? err.message : '잠시 후 다시 시도해 주세요.'
