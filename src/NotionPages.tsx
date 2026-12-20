import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, RefreshCw, Search, X } from 'lucide-react'
import type { NotionPage } from '../shared/notion'
import { ApiError, request } from './api'
import { IconButton } from './ui'

type Batch = { pages: NotionPage[]; nextCursor: string | null }

export function usePages(path: string) {
  const [pages, setPages] = useState<NotionPage[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<Error>()
  const revision = useRef(0)

  async function load(after: string | null) {
    const ticket = ++revision.current
    setBusy(true)
    setError(undefined)
    try {
      const batch = await request<Batch>(path + (after ? '?cursor=' + encodeURIComponent(after) : ''))
      if (ticket !== revision.current) return
      setPages((previous) => {
        const byId = new Map((after ? previous : []).map((page) => [page.id, page]))
        for (const page of batch.pages) byId.set(page.id, page)
        return [...byId.values()]
      })
      setCursor(batch.nextCursor)
    } catch (err) {
      if (ticket !== revision.current) return
      if (err instanceof ApiError && err.status === 401) setPages([])
      setError(err as Error)
    } finally {
      if (ticket === revision.current) setBusy(false)
    }
  }
  useEffect(() => {
    void load(null)
    return () => {
      revision.current++
    }
  }, [path])
  return {
    pages,
    busy,
    error,
    more: !!cursor,
    loadMore: () => load(cursor),
    refresh: () => {
      setCursor(null)
      void load(null)
    },
  }
}

function treeRows(pages: NotionPage[], collapsed: Set<string>, query: string) {
  const term = query.trim().normalize().toLowerCase()
  if (term) {
    return pages
      .filter((p) => p.title.normalize().toLowerCase().includes(term))
      .map((page) => ({ page, depth: 0, expandable: false }))
  }

  // A parent may arrive in a later batch. Keep its children reachable in the meantime.
  const ids = new Set(pages.map((page) => page.id))
  const children = new Map<string | undefined, NotionPage[]>()
  for (const page of pages) {
    const parent = page.parentId && ids.has(page.parentId) ? page.parentId : undefined
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(page)
  }
  const rows: { page: NotionPage; depth: number; expandable: boolean }[] = []
  function append(parent: string | undefined, depth: number) {
    for (const page of children.get(parent) ?? []) {
      rows.push({ page, depth, expandable: children.has(page.id) })
      if (!collapsed.has(page.id)) append(page.id, depth + 1)
    }
  }
  append(undefined, 0)
  return rows
}

export function PageTree({
  list,
  selected,
  select,
}: {
  list: ReturnType<typeof usePages>
  selected?: string
  select: (page: NotionPage) => void
}) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const rows = useMemo(() => treeRows(list.pages, collapsed, query), [list.pages, collapsed, query])
  const field = useRef<HTMLInputElement>(null)
  function toggle(id: string) {
    const next = new Set(collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setCollapsed(next)
  }
  return (
    <>
      <div className="nav-main">
        <div className="search">
          <Search />
          <input
            aria-label="페이지 검색"
            ref={field}
            placeholder="페이지 제목 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && rows.length) select(rows[0].page)
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
            }}
          />
          {query && (
            <IconButton
              label="검색 지우기"
              onClick={() => {
                setQuery('')
                field.current?.focus()
              }}
            >
              <X />
            </IconButton>
          )}
        </div>
        <div className="between notion-heading">
          <h2>
            {query.trim() ? '검색 결과' : 'Notion 페이지'}{' '}
            <span>{query.trim() ? rows.length : list.pages.length}</span>
          </h2>
          <IconButton label="페이지 목록 새로고침" disabled={list.busy} onClick={list.refresh}>
            <RefreshCw />
          </IconButton>
        </div>
      </div>
      <nav className="nav-scroll" aria-label="Notion 페이지" aria-busy={list.busy}>
        {rows.map(({ page, depth, expandable }) => {
          const expanded = !collapsed.has(page.id)
          return (
            <div
              className={'nav-item notion-row' + (selected === page.id ? ' chosen' : '')}
              key={page.id}
              style={{ paddingInlineStart: Math.min(depth, 5) * 14 }}
            >
              {expandable && (
                <IconButton
                  className="notion-toggle"
                  label={page.title + ' 하위 페이지'}
                  aria-expanded={expanded}
                  onClick={() => toggle(page.id)}
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                </IconButton>
              )}
              <button
                className="grow"
                title={page.title}
                aria-current={selected === page.id ? 'page' : undefined}
                onClick={() => select(page)}
              >
                {!expandable && <FileText />}
                <span>{page.title || '제목 없음'}</span>
              </button>
            </div>
          )
        })}
        {!list.busy && !list.error && !rows.length && (
          <p role="status">
            {query.trim() ? '불러온 페이지에 일치하는 제목이 없습니다.' : '표시할 페이지가 없습니다.'}
          </p>
        )}
        {list.busy && <p role="status">페이지를 불러오는 중…</p>}
        {list.more && !list.busy && !list.error && (
          <button className="nav-item" onClick={list.loadMore}>
            <ChevronDown />
            페이지 더 불러오기
          </button>
        )}
      </nav>
    </>
  )
}
