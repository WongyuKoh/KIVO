import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownAZ,
  ArrowUpRight,
  BookOpen,
  File,
  List,
  LockKeyhole,
  Search,
  X,
  Asterisk,
  ExternalLink,
  ArrowUpDown,
} from 'lucide-react'
import type { NotionPage, NotionSpace } from '../shared/notion'
import { request, errorText } from './api'
import { IconButton } from './ui'
import { Markdown } from './Markdown'
import { parseNotionBlocks, type NotionBlock } from './notionBlocks'
import './NotionDocument.css'

export type Content = {
  markdown: string
  truncated: boolean
  appearance?: Appearance
  icon?: string
  cover?: string
}
type LinkBlock = Extract<NotionBlock, { url: string }>
type Row = NotionPage & { date?: string; tag?: string }
type Result = { pages: Row[]; nextCursor: string | null }
type Navigation = {
  space: NotionSpace
  links: Map<string, NotionPage>
  onLink: (title: string) => void
  open: (page: NotionPage) => void
}
export type Appearance = {
  cover?: string
  icon?: string
  links?: Record<string, { label?: string; icon?: string }>
}
type Layout = Navigation & { appearance: Appearance }

function pageId(url: string) {
  const id = URL.parse(url)?.pathname.match(
    /(?:-|\/)([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i,
  )?.[1]
  return id?.toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

function mark(icon: string | undefined, fallback: ReactNode) {
  if (!icon) return fallback
  if (/^data:image\/(?:png|webp|svg\+xml);base64,/.test(icon)) return <img src={icon} alt="" />
  if (/^https:\/\/(?:[\w-]+\.)*notion\.(?:com|so)\//i.test(icon))
    return <img src={icon} alt="" referrerPolicy="no-referrer" />
  if (icon.startsWith('/icons/'))
    return <img src={'https://www.notion.so' + icon} alt="" referrerPolicy="no-referrer" />
  return [...icon].length <= 10 ? icon : fallback
}

function BlockLink({ block, ctx }: { block: LinkBlock; ctx: Layout }) {
  const url = block.url
  const id = pageId(url)
  const alias = block.type === 'alias'
  const custom = ctx.appearance.links?.[alias ? (URL.parse(url)?.hash.slice(1) ?? '') : (id ?? '')]
  const title = block.title || custom?.label || (alias ? 'Notion 바로가기' : '제목 없음')
  const icon = block.icon || custom?.icon || ctx.links.get(title.normalize())?.icon
  const content = (
    <>
      <span className="nt-symbol" aria-hidden="true">
        {mark(icon, alias ? <ArrowUpRight /> : <File />)}
      </span>
      <span>{title}</span>
    </>
  )
  if (alias || block.external || !id || url.includes('#'))
    return (
      <a className="nt-link" target="_blank" rel="noopener noreferrer" href={url}>
        {content}
      </a>
    )
  return (
    <a
      className="nt-link"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        event.preventDefault()
        ctx.open({ id, title, url, icon })
      }}
    >
      {content}
    </a>
  )
}

function rowDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return value
  const date = new Date(value.slice(0, 10))
  if (!Number.isFinite(date.getTime())) return value
  return (
    '@' +
    date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  )
}

function Database({ block, ctx }: { block: LinkBlock; ctx: Layout }) {
  const [results, setResults] = useState<Result>()
  const [error, setError] = useState('')
  const [searching, setSearching] = useState(false)
  const [filter, setFilter] = useState('')
  const [sorted, setSorted] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const source = block.source?.match(/^collection:\/\/([a-f\d-]{32,36})$/i)?.[1]
  const path =
    ctx.space.database && source
      ? 'notion/' + encodeURIComponent(ctx.space.id) + '/database/' + source
      : undefined
  useEffect(() => {
    if (!path) return
    let mounted = true
    setError('')
    setResults(undefined)
    request<Result>(path).then(
      (data) => {
        if (mounted) setResults(data)
      },
      (err) => {
        if (mounted) setError(errorText(err))
      },
    )
    return () => {
      mounted = false
    }
  }, [path, attempt])
  const match = filter.trim().normalize().toLowerCase()
  const rows =
    results?.pages.filter((row) =>
      [row.title, row.date, row.tag].some((s) => s?.normalize().toLowerCase().includes(match)),
    ) ?? []
  if (sorted) rows.sort((a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }))
  const title = block.title || '데이터베이스'
  const original = (
    <a
      className="nt-open-db"
      href={block.url}
      target="_blank"
      rel="noopener noreferrer"
      title="Notion에서 데이터베이스 열기"
    >
      <List />
      <span>{title}</span>
      <ArrowUpRight />
    </a>
  )
  return (
    <section className="nt-database" aria-label={title}>
      <div className="nt-db-bar">
        {original}
        {results && results.pages.length > 0 && (
          <div className="nt-db-actions">
            <IconButton label="이름순 정렬" aria-pressed={sorted} onClick={() => setSorted(!sorted)}>
              {sorted ? <ArrowDownAZ /> : <ArrowUpDown />}
            </IconButton>
            <IconButton
              label="목록에서 찾기"
              aria-expanded={searching}
              onClick={() => {
                setSearching(!searching)
                setFilter('')
              }}
            >
              <Search />
            </IconButton>
          </div>
        )}
        <a className="nt-db-original" href={block.url} target="_blank" rel="noopener noreferrer">
          Notion에서 열기
          <ExternalLink />
        </a>
      </div>
      {searching && (
        <div className="nt-find">
          <Search />
          <input
            autoFocus
            value={filter}
            aria-label="데이터베이스 검색"
            placeholder="목록에서 찾기"
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearching(false)
                setFilter('')
              }
            }}
          />
          <IconButton
            label="목록 검색 닫기"
            onClick={() => {
              setFilter('')
              setSearching(false)
            }}
          >
            <X />
          </IconButton>
        </div>
      )}
      {path &&
        (error ? (
          <div className="nt-db-status" role="alert">
            {error} <button onClick={() => setAttempt((a) => a + 1)}>다시 시도</button>
          </div>
        ) : !results ? (
          <div className="nt-db-status" role="status">
            목록을 불러오는 중…
          </div>
        ) : rows.length === 0 ? (
          <div className="nt-db-status">
            {match ? '검색 결과가 없습니다.' : '표시할 항목이 없습니다.'}
          </div>
        ) : (
          <>
            {rows.slice(0, expanded ? undefined : 10).map((row) => (
              <button key={row.id} className="nt-db-row" onClick={() => ctx.open(row)}>
                <span className="nt-symbol" aria-hidden="true">
                  {mark(row.icon, <Asterisk />)}
                </span>
                <span className="nt-db-title">
                  {row.title}
                  {row.date && <time dateTime={row.date}> {rowDate(row.date)}</time>}
                </span>
                {row.tag && <span className="nt-tag">{row.tag}</span>}
              </button>
            ))}
            {rows.length > 10 && (
              <button className="nt-expand" onClick={() => setExpanded(!expanded)}>
                {expanded ? '접기' : '항목 더 보기'}
              </button>
            )}
          </>
        ))}
    </section>
  )
}

function Blocks({ blocks, ctx }: { blocks: NotionBlock[]; ctx: Layout }) {
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'columns':
        return (
          <div
            className="nt-columns"
            key={i}
            style={{
              gridTemplateColumns: b.columns.map((c) => 'minmax(0,' + c.ratio + 'fr)').join(' '),
            }}
          >
            {b.columns.map((col, j) => (
              <div className="nt-column" key={j}>
                <Blocks blocks={col.blocks} ctx={ctx} />
              </div>
            ))}
          </div>
        )
      case 'callout':
        return (
          <div className="nt-callout" key={i}>
            {b.icon && <span className="nt-symbol">{mark(b.icon, null)}</span>}
            <div>
              <Blocks blocks={b.blocks} ctx={ctx} />
            </div>
          </div>
        )
      case 'page':
      case 'alias':
        return <BlockLink key={i} block={b} ctx={ctx} />
      case 'database':
        return <Database key={i} block={b} ctx={ctx} />
      case 'markdown':
        return (
          <fieldset key={i} disabled className="notion-content">
            <Markdown
              body={b.text}
              editing={false}
              titles={[]}
              hasLink={(target) => ctx.links.has(target.normalize())}
              onLink={ctx.onLink}
              onChange={() => {}}
            />
          </fieldset>
        )
    }
  })
}

function Outline({ headings }: { headings: HTMLElement[] }) {
  const [active, setActive] = useState(0)
  useEffect(() => {
    const main = headings[0]?.closest('main')
    if (!main) return
    function update() {
      const top = main!.getBoundingClientRect().top + 90
      const next = headings.findLastIndex((item) => item.getBoundingClientRect().top <= top)
      setActive(Math.max(0, next))
    }
    main.addEventListener('scroll', update, { passive: true })
    return () => main.removeEventListener('scroll', update)
  }, [headings])
  if (headings.length < 2) return null
  return (
    <nav className="nt-outline" aria-label="페이지 목차">
      {headings.map((item, index) => (
        <button
          key={index}
          aria-current={active === index ? 'location' : undefined}
          onClick={() => {
            item.scrollIntoView({ block: 'start' })
            setActive(index)
          }}
        >
          <span>{item.textContent}</span>
        </button>
      ))}
    </nav>
  )
}

export function NotionDocument({
  page,
  data,
  appearance,
  home,
  children,
  ...navigation
}: Navigation & {
  page: NotionPage
  data?: Content
  appearance: Appearance
  home: boolean
  children: ReactNode
}) {
  const blocks = useMemo(() => parseNotionBlocks(data?.markdown ?? ''), [data])
  const wide = blocks.some((b) => b.type === 'columns' || b.type === 'database')
  const icon = appearance.icon || data?.icon || page.icon
  const cover = appearance.cover || data?.cover
  const banner = !!cover || home
  const ref = useRef<HTMLElement>(null)
  const [headings, setHeadings] = useState<HTMLElement[]>([])
  useEffect(() => {
    const list = Array.from(ref.current?.querySelectorAll<HTMLElement>('.md-reader :is(h1,h2,h3)') ?? [])
    list.forEach((el, i) => {
      el.id = 'notion-heading-' + i
    })
    setHeadings(list)
  }, [blocks])
  return (
    <main
      className={'nt-sheet' + (wide || home ? ' nt-wide' : '') + (banner ? ' nt-covered' : '')}
      onScroll={(event) =>
        event.currentTarget.classList.toggle('nt-scrolled', event.currentTarget.scrollTop > 50)
      }
    >
      {banner && (
        <div className="nt-cover" aria-hidden="true">
          {cover ? (
            <img referrerPolicy="no-referrer" alt="" src={cover} />
          ) : (
            <span>{navigation.space.name}</span>
          )}
        </div>
      )}
      <article ref={ref}>
        {(!!icon || home) && (
          <div className="nt-page-icon" aria-hidden="true">
            {mark(icon, <BookOpen />)}
          </div>
        )}
        <div className="metadata">
          <span>
            <LockKeyhole />
            읽기 전용
          </span>
          <a href={page.url} target="_blank" rel="noopener noreferrer">
            <ArrowUpRight />
            Notion 원본 열기
          </a>
        </div>
        <h1>{page.title || '제목 없음'}</h1>
        {children}
        <div className="nt-body">
          <Blocks blocks={blocks} ctx={{ ...navigation, appearance }} />
        </div>
      </article>
      <Outline headings={headings} />
    </main>
  )
}
