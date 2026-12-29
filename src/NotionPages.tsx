import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  Clock3,
  FileText,
  House,
  LockKeyhole,
  RefreshCw,
  Search,
  Star,
  Users,
  X,
} from 'lucide-react'
import type { NotionPage, NotionSpace } from '../shared/notion'
import { ApiError, errorText, request } from './api'
import { formatDate, IconButton } from './ui'
import './NotionPages.css'

type Batch = { pages: NotionPage[]; nextCursor: string | null }
const groups = [
  { id: 'favorites', label: '즐겨찾기', icon: Star },
  { id: 'shared', label: '공유된 페이지', icon: Users },
  { id: 'private', label: '개인 페이지', icon: LockKeyhole },
]

export function usePages(path: string, remoteSearch: boolean, sections: string[] = []) {
  const [pages, setPages] = useState<NotionPage[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<Error>()
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const term = query.trim()
  const search = remoteSearch ? term : ''
  const source = search ? '' : group
  const revision = useRef(0)
  async function load(after: string | null) {
    const ticket = ++revision.current
    setBusy(true)
    setError(undefined)
    const params = new URLSearchParams()
    if (after) params.set('cursor', after)
    if (search) params.set('query', search)
    if (source) params.set('source', source)
    try {
      const batch = await request<Batch>(path + (params.size ? '?' + params : ''))
      if (ticket !== revision.current) return
      setPages((prev) => {
        const pages = new Map((after ? prev : []).map((p) => [p.id, p]))
        for (const page of batch.pages) pages.set(page.id, page)
        return [...pages.values()]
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
    setPages([])
    setCursor(null)
    setBusy(true)
    setError(undefined)
    const timer = window.setTimeout(() => void load(null), search ? 350 : 0)
    return () => {
      window.clearTimeout(timer)
      revision.current++
    }
  }, [path, search, source])
  const filtered =
    term && !remoteSearch
      ? pages.filter((p) => p.title.normalize().toLowerCase().includes(term.normalize().toLowerCase()))
      : pages
  const title = term
    ? '검색 결과'
    : (groups.find((g) => g.id === group)?.label ??
      (sections.includes('recent') ? '최근 본 페이지' : '페이지'))
  return {
    pages,
    filtered,
    query,
    setQuery,
    group,
    title,
    sections,
    busy,
    error,
    more: !!cursor,
    remoteSearch,
    loadMore: () => load(cursor),
    refresh: () => load(null),
    switchGroup: (id: string) => {
      setQuery('')
      setGroup(id)
    },
  }
}

type List = ReturnType<typeof usePages>
type Select = { select: (page: NotionPage) => void }
export function PageIcon({ page }: { page: NotionPage }) {
  return page.icon ? (
    <span aria-hidden="true" className="notion-emoji">
      {page.icon}
    </span>
  ) : (
    <FileText aria-hidden="true" />
  )
}

export function WorkspaceNav({
  list,
  active,
  select,
  recent,
  home,
  landing,
  goHome,
  search,
}: Select & {
  list: List
  active?: NotionPage
  recent: NotionPage[]
  home: (group: string) => void
  landing?: NotionPage
  goHome: () => void
  search: () => void
}) {
  const options = [
    { id: '', label: landing ? '최근 본 페이지' : '워크스페이스 홈', icon: landing ? Clock3 : House },
    ...groups.filter((g) => list.sections.includes(g.id)),
  ]
  return (
    <nav className="nav-scroll" aria-label="Notion 탐색">
      <button className="nav-item" onClick={search}>
        <Search />
        검색<kbd>⌘ K</kbd>
      </button>
      {landing && (
        <button
          className={'nav-item' + (active?.id === landing.id ? ' chosen' : '')}
          aria-current={active?.id === landing.id ? 'page' : undefined}
          onClick={goHome}
        >
          <House />
          워크스페이스 홈
        </button>
      )}
      {options.map(({ id, label, icon: Icon }) => {
        const selected = !active && list.group === id && !list.query.trim()
        return (
          <button
            className={'nav-item' + (selected ? ' chosen' : '')}
            aria-current={selected ? 'page' : undefined}
            key={id}
            onClick={() => home(id)}
          >
            <Icon />
            {label}
          </button>
        )
      })}
      {recent.length > 0 && (
        <>
          <h2 className="notion-list-heading">최근 열어본 페이지</h2>
          {recent.map((page) => (
            <button
              key={page.id}
              className={'nav-item' + (active?.id === page.id ? ' chosen' : '')}
              aria-current={active?.id === page.id ? 'page' : undefined}
              onClick={() => select(page)}
            >
              <PageIcon page={page} />
              <span>{page.title}</span>
            </button>
          ))}
        </>
      )}
    </nav>
  )
}

export function WorkspaceHome({
  list,
  space,
  select,
  field,
}: Select & { list: List; space: NotionSpace; field: RefObject<HTMLInputElement | null> }) {
  const needsSearch = space.sections?.length === 0
  return (
    <main>
      <section className="notion-home">
        <div className="notion-identity">
          <h1>{space.name}</h1>
        </div>
        <div className="search">
          <Search aria-hidden="true" />
          <input
            ref={field}
            type="text"
            aria-label="페이지 검색"
            maxLength={200}
            placeholder={
              list.remoteSearch ? '워크스페이스에서 페이지 검색' : '불러온 페이지에서 제목 검색'
            }
            value={list.query}
            onChange={(e) => list.setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && !list.busy && list.filtered.length) select(list.filtered[0])
              if (e.key === 'Escape') list.setQuery('')
            }}
          />
          {list.query && (
            <IconButton
              label="검색 지우기"
              onClick={() => {
                list.setQuery('')
                field.current?.focus()
              }}
            >
              <X />
            </IconButton>
          )}
        </div>
        <div className="between notion-pages-heading">
          <h2>
            {list.title}
            {list.filtered.length > 0 && (
              <span>
                {list.filtered.length}
                {list.more ? '+' : ''}
              </span>
            )}
          </h2>
          <IconButton label="페이지 목록 새로고침" disabled={list.busy} onClick={list.refresh}>
            <RefreshCw />
          </IconButton>
        </div>
        <div className="notion-pages" aria-label="Notion 페이지" role="list" aria-busy={list.busy}>
          {list.filtered.map((page) => (
            <div role="listitem" key={page.id}>
              <button className="notion-page" onClick={() => select(page)}>
                <PageIcon page={page} />
                <span>{page.title || '제목 없음'}</span>
                {page.updated && Number.isFinite(Date.parse(page.updated)) && (
                  <time dateTime={page.updated} title="마지막 수정">
                    <Clock3 />
                    {formatDate(page.updated)}
                  </time>
                )}
              </button>
              <a
                className="icon"
                href={page.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={page.title + ' Notion에서 열기'}
                title="Notion에서 열기"
              >
                <ArrowUpRight />
              </a>
            </div>
          ))}
        </div>
        {list.busy ? (
          <p className="notion-feedback" role="status">
            페이지를 불러오는 중…
          </p>
        ) : list.error ? (
          <div role="alert" className="notion-feedback space-error">
            {errorText(list.error)}{' '}
            <button className="link" onClick={list.loadMore}>
              다시 시도
            </button>
          </div>
        ) : (
          <>
            {!list.filtered.length && (
              <p role="status" className="notion-feedback">
                {list.query.trim()
                  ? '일치하는 페이지가 없습니다.'
                  : needsSearch
                    ? '위 검색창에서 열고 싶은 페이지를 찾아보세요.'
                    : '표시할 페이지가 없습니다.'}
              </p>
            )}
            {list.more && (
              <button className="notion-more link" onClick={list.loadMore}>
                <ChevronDown />
                페이지 더 불러오기
              </button>
            )}
          </>
        )}
      </section>
    </main>
  )
}
