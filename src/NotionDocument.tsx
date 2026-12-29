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
  ChevronRight,
  Info,
  Link2,
  Play,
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
  fullWidth?: boolean
  smallText?: boolean
  appearance?: Appearance
  icon?: string
  cover?: string
}
type LinkBlock = Extract<NotionBlock, { type: 'page' | 'alias' | 'folder' | 'database' }>
type RowProperty = { name: string; values: string[] }
type Row = NotionPage & {
  date?: string
  tag?: string
  properties?: RowProperty[]
  cells?: Record<string, string[]>
  groupValues?: string[]
}
type DatabaseView = {
  type?: string
  name?: string
  displayProperties?: string[]
  groupBy?: { property: string; propertyType?: string }
  sorts?: { property: string; direction: 'ascending' | 'descending' }[]
}
type Result = { pages: Row[]; nextCursor: string | null; view?: DatabaseView }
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
type Layout = Navigation & { appearance: Appearance; headings: HTMLElement[]; pageUrl: string }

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
  if (/^https:\/\/s3-us-west-2\.amazonaws\.com\/public\.notion-static\.com\//.test(icon))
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
        {mark(icon, alias ? <ArrowUpRight /> : block.type === 'folder' ? <BookOpen /> : <File />)}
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

function colorClass(color?: string) {
  return color ? ' nt-color-' + color : ''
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

function propertyLabel(value: string) {
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const date = new Date(value)
    if (Number.isFinite(date.getTime()))
      return date.toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' })
  }
  if (/^https:\/\//.test(value)) {
    try {
      const url = new URL(value)
      return /(^|\.)notion\.(com|so)$/.test(url.hostname)
        ? 'Notion 페이지'
        : url.hostname.replace(/^www\./, '')
    } catch {
      return value
    }
  }
  return value
}

function RowProperties({ row }: { row: Row }) {
  if (row.properties?.length)
    return (
      <span className="nt-props">
        {row.properties.map((property, i) => (
          <span className="nt-prop" key={property.name + i} title={property.name}>
            <span className="nt-prop-name">{property.name}</span>
            {property.values.map((value, j) => (
              <span className="nt-prop-value" key={value + j}>
                {propertyLabel(value)}
              </span>
            ))}
          </span>
        ))}
      </span>
    )
  if (row.tag) return <span className="nt-tag">{row.tag}</span>
  return null
}

function GalleryView({ rows, ctx }: { rows: Row[]; ctx: Layout }) {
  return (
    <div className="nt-gallery" role="list">
      {rows.map((row) => (
        <button key={row.id} className="nt-gallery-card" role="listitem" onClick={() => ctx.open(row)}>
          <span className="nt-card-title">
            <span className="nt-symbol" aria-hidden="true">
              {mark(row.icon, <Asterisk />)}
            </span>
            <span>{row.title}</span>
          </span>
          {row.date && (
            <time className="nt-card-date" dateTime={row.date}>
              {rowDate(row.date)}
            </time>
          )}
          <RowProperties row={row} />
        </button>
      ))}
    </div>
  )
}

function BoardView({ rows, ctx }: { rows: Row[]; ctx: Layout }) {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const values = row.groupValues?.length ? row.groupValues : ['기타']
    for (const value of new Set(values)) {
      const items = groups.get(value) ?? []
      items.push(row)
      groups.set(value, items)
    }
  }
  return (
    <div className="nt-board">
      {[...groups].map(([name, items]) => (
        <section className="nt-board-group" key={name} aria-label={name}>
          <h3>
            <span>{name}</span>
            <small>{items.length}</small>
          </h3>
          <div className="nt-board-cards">
            {items.map((row, i) => (
              <button key={row.id + i} className="nt-board-card" onClick={() => ctx.open(row)}>
                <span className="nt-card-title">
                  <span className="nt-symbol" aria-hidden="true">
                    {mark(row.icon, <Asterisk />)}
                  </span>
                  <span>{row.title}</span>
                </span>
                {row.date && (
                  <time className="nt-card-date" dateTime={row.date}>
                    {rowDate(row.date)}
                  </time>
                )}
                <RowProperties row={row} />
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function DataTable({ rows, names }: { rows: Row[]; names: string[] }) {
  return (
    <div className="nt-data-table-wrap">
      <table className="nt-data-table">
        <thead>
          <tr>
            {names.map((name) => (
              <th scope="col" key={name}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {names.map((name, i) => {
                const values = row.cells?.[name] ?? (i === 0 ? [row.title] : [])
                return (
                  <td key={name + i}>
                    {values.length ? (
                      values.map((value) => propertyLabel(value)).join(', ')
                    ) : (
                      <span aria-label="빈 값" />
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
      [
        row.title,
        row.date,
        row.tag,
        ...(row.properties?.flatMap((property) => [property.name, ...property.values]) ?? []),
        ...(row.cells ? Object.values(row.cells).flat() : []),
      ].some((value) => value?.normalize().toLowerCase().includes(match)),
    ) ?? []
  if (sorted) rows.sort((a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }))
  const title = block.title || '데이터베이스'
  const view = results?.view
  const viewType = view?.type
  const tableNames = view?.displayProperties?.filter((name) => name !== 'url') ?? []
  const visible = rows.slice(0, expanded ? undefined : 10)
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
    <section className={'nt-database' + (viewType ? ' nt-view-' + viewType : '')} aria-label={title}>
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
            {viewType === 'gallery' ? (
              <GalleryView rows={visible} ctx={ctx} />
            ) : viewType === 'board' ? (
              <BoardView rows={visible} ctx={ctx} />
            ) : viewType === 'table' && tableNames.length ? (
              <DataTable rows={visible} names={tableNames} />
            ) : (
              <div className="nt-db-list">
                {visible.map((row) => (
                  <button key={row.id} className="nt-db-row" onClick={() => ctx.open(row)}>
                    <span className="nt-symbol" aria-hidden="true">
                      {mark(row.icon, <Asterisk />)}
                    </span>
                    <span className="nt-db-title">
                      {row.title}
                      {row.date && <time dateTime={row.date}> {rowDate(row.date)}</time>}
                    </span>
                    <RowProperties row={row} />
                  </button>
                ))}
              </div>
            )}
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

function InlineMarkdown({ body, ctx }: { body: string; ctx: Layout }) {
  return (
    <Markdown
      body={body}
      editing={false}
      titles={[]}
      hasLink={(target) => ctx.links.has(target.normalize())}
      onLink={ctx.onLink}
      onChange={() => {}}
    />
  )
}

function plainInline(value: string) {
  return value
    .replace(/\uE000[^\uE001]*\uE001|\uE002/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|__|[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function NotionTabs({ block, ctx }: { block: Extract<NotionBlock, { type: 'tabs' }>; ctx: Layout }) {
  const [selected, setSelected] = useState(0)
  const active = Math.min(selected, block.tabs.length - 1)
  return (
    <div className="nt-tabs">
      <div className="nt-tablist" role="tablist">
        {block.tabs.map((tab, i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={i === active}
            onClick={() => setSelected(i)}
          >
            {tab.icon && (
              <span className="nt-symbol" aria-hidden="true">
                {mark(tab.icon, null)}
              </span>
            )}
            <span>{plainInline(tab.title) || '탭 ' + (i + 1)}</span>
          </button>
        ))}
      </div>
      <div className="nt-tabpanel" role="tabpanel">
        <Blocks blocks={block.tabs[active]?.blocks ?? []} ctx={ctx} />
      </div>
    </div>
  )
}

function NotionTable({ block, ctx }: { block: Extract<NotionBlock, { type: 'table' }>; ctx: Layout }) {
  const columnCount = Math.max(block.columns.length, ...block.rows.map((row) => row.cells.length), 0)
  return (
    <div className={'nt-table-wrap' + (block.fitPageWidth ? ' nt-fit' : '')}>
      <table className="nt-table">
        {block.columns.length > 0 && (
          <colgroup>
            {block.columns.map((column, i) => (
              <col
                key={i}
                className={colorClass(column.color).trim() || undefined}
                style={column.width ? { width: column.width } : undefined}
              />
            ))}
          </colgroup>
        )}
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className={colorClass(row.color).trim() || undefined}>
              {Array.from({ length: columnCount }, (_, columnIndex) => {
                const cell = row.cells[columnIndex] ?? { header: false, text: '' }
                const header =
                  cell.header ||
                  (block.headerRow && rowIndex === 0) ||
                  (block.headerColumn && columnIndex === 0)
                const Cell = header ? 'th' : 'td'
                return (
                  <Cell
                    key={columnIndex}
                    scope={
                      header ? (block.headerColumn && columnIndex === 0 ? 'row' : 'col') : undefined
                    }
                    className={'nt-table-cell' + colorClass(cell.color)}
                  >
                    {cell.text ? <InlineMarkdown body={cell.text} ctx={ctx} /> : null}
                  </Cell>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const mediaNames = {
  image: '이미지',
  video: '동영상',
  audio: '오디오',
  file: '파일',
  pdf: 'PDF',
} as const

function attachedFileUrl(ctx: Layout, source: string) {
  return '/api/notion/' + encodeURIComponent(ctx.space.id) + '/file?source=' + encodeURIComponent(source)
}

type VideoPlayback = 'checking' | 'inline' | 'notion' | 'unavailable'

function AttachedVideo({ src, pageUrl }: { src: string; pageUrl: string }) {
  const region = useRef<HTMLDivElement>(null)
  const [playback, setPlayback] = useState<VideoPlayback>('checking')

  useEffect(() => {
    const controller = new AbortController()
    async function check() {
      let next: VideoPlayback = 'unavailable'
      try {
        // Inspect the same-origin file route without following a Notion redirect in the background.
        const response = await fetch(src, {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
        })
        if (response.type === 'opaqueredirect') next = 'notion'
        else if (response.ok && response.headers.get('content-type')?.startsWith('video/'))
          next = 'inline'
      } catch {
        // The original remains available when KIVO cannot check the file.
      }
      if (!controller.signal.aborted) setPlayback(next)
    }

    // Do not request files in collapsed toggles or far below the visible document.
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        void check()
      },
      { rootMargin: '240px' },
    )
    if (region.current) observer.observe(region.current)
    return () => {
      observer.disconnect()
      controller.abort()
    }
  }, [src])

  return (
    <div ref={region}>
      {playback === 'checking' ? (
        <div className="nt-media-placeholder" role="status">
          <File aria-hidden="true" />
          <span>동영상을 확인하는 중…</span>
        </div>
      ) : playback === 'inline' ? (
        <video
          controls
          playsInline
          preload="metadata"
          src={src}
          onError={() => setPlayback('unavailable')}
        />
      ) : playback === 'notion' ? (
        <div className="nt-media-placeholder">
          <Play aria-hidden="true" />
          <span>동영상이 Notion 새 탭에서 열립니다.</span>
          <a href={src} target="_blank" rel="noopener noreferrer">
            Notion에서 재생
            <ArrowUpRight aria-hidden="true" />
          </a>
        </div>
      ) : (
        <div className="nt-media-placeholder">
          <File aria-hidden="true" />
          <span>KIVO에서 동영상을 재생할 수 없습니다.</span>
          <a href={pageUrl} target="_blank" rel="noopener noreferrer">
            Notion 원본 열기
            <ArrowUpRight aria-hidden="true" />
          </a>
        </div>
      )}
    </div>
  )
}

function MediaBlock({ block, ctx }: { block: Extract<NotionBlock, { type: 'media' }>; ctx: Layout }) {
  const remote = /^https:\/\//i.test(block.source) && URL.canParse(block.source)
  const attached = /^notion-file-block:\/\//i.test(block.source)
  const src = remote ? block.source : attached ? attachedFileUrl(ctx, block.source) : undefined
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  const caption = block.caption ? (
    <figcaption>
      <InlineMarkdown body={block.caption} ctx={ctx} />
    </figcaption>
  ) : null
  const className = 'nt-media nt-media-' + block.kind + colorClass(block.color)
  if (src && attached && block.kind === 'video')
    return (
      <figure className={className}>
        <AttachedVideo key={src} src={src} pageUrl={ctx.pageUrl} />
        {caption}
      </figure>
    )
  if (src && !failed && block.kind === 'image')
    return (
      <figure className={className}>
        <img
          src={src}
          alt={plainInline(block.caption) || 'Notion 이미지'}
          loading="lazy"
          referrerPolicy={remote ? 'no-referrer' : undefined}
          onError={() => setFailed(true)}
        />
        {caption}
      </figure>
    )
  if (src && !failed && block.kind === 'video')
    return (
      <figure className={className}>
        <video controls preload="metadata" src={src} onError={() => setFailed(true)} />
        {caption}
      </figure>
    )
  if (src && !failed && block.kind === 'audio')
    return (
      <figure className={className}>
        <audio controls preload="metadata" src={src} onError={() => setFailed(true)} />
        {caption}
      </figure>
    )
  if (src && (block.kind === 'file' || block.kind === 'pdf'))
    return (
      <figure className={className}>
        <a className="nt-file-link" href={src} target="_blank" rel="noopener noreferrer">
          <File />
          <span>{plainInline(block.caption) || mediaNames[block.kind] + ' 열기'}</span>
          <ArrowUpRight />
        </a>
        {caption}
      </figure>
    )
  return (
    <figure className={className}>
      <div className="nt-media-placeholder">
        <File />
        <span>Notion에 첨부된 {mediaNames[block.kind]}을 표시할 수 없습니다.</span>
        <a href={src ?? ctx.pageUrl} target="_blank" rel="noopener noreferrer">
          Notion에서 열기
          <ArrowUpRight />
        </a>
      </div>
      {caption}
    </figure>
  )
}

function TableOfContents({ headings }: { headings: HTMLElement[] }) {
  if (!headings.length) return null
  return (
    <nav className="nt-toc" aria-label="페이지 목차">
      {headings.map((heading, index) => (
        <button
          key={heading.id || index}
          type="button"
          data-level={heading.tagName.slice(1)}
          onClick={() => heading.scrollIntoView({ block: 'start' })}
        >
          {heading.textContent}
        </button>
      ))}
    </nav>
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
          <div className={'nt-callout' + colorClass(b.color)} key={i}>
            {b.icon && <span className="nt-symbol">{mark(b.icon, null)}</span>}
            <div>
              <Blocks blocks={b.blocks} ctx={ctx} />
            </div>
          </div>
        )
      case 'quote':
        return (
          <blockquote className={'nt-quote' + colorClass(b.color)} key={i}>
            <Blocks blocks={b.blocks} ctx={ctx} />
          </blockquote>
        )
      case 'toggle':
        return (
          <details className={'nt-toggle' + colorClass(b.color)} key={i}>
            <summary className={b.heading ? 'nt-toggle-heading nt-' + b.heading : undefined}>
              <ChevronRight aria-hidden="true" />
              <span>{plainInline(b.title) || '토글'}</span>
            </summary>
            <div className="nt-toggle-body">
              <Blocks blocks={b.blocks} ctx={ctx} />
            </div>
          </details>
        )
      case 'tabs':
        return <NotionTabs key={i} block={b} ctx={ctx} />
      case 'table':
        return <NotionTable key={i} block={b} ctx={ctx} />
      case 'toc':
        return (
          <div className={'nt-toc-block' + colorClass(b.color)} key={i}>
            <TableOfContents headings={ctx.headings} />
          </div>
        )
      case 'media':
        return <MediaBlock key={i} block={b} ctx={ctx} />
      case 'bookmark':
        return (
          <a className="nt-bookmark" key={i} href={b.url} target="_blank" rel="noopener noreferrer">
            <span className="nt-bookmark-icon" aria-hidden="true">
              <Link2 />
            </span>
            <span className="nt-bookmark-text">
              <strong>{b.label}</strong>
              <small>{b.url}</small>
            </span>
            <ArrowUpRight aria-hidden="true" />
          </a>
        )
      case 'unavailable':
        return (
          <div className="nt-unavailable" role="note" key={i}>
            <Info aria-hidden="true" />
            <span>이 동기화 블록의 원본은 현재 Notion 연결에 공유되어 있지 않습니다.</span>
          </div>
        )
      case 'page':
      case 'alias':
      case 'folder':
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
  const wide =
    data?.fullWidth === true ||
    blocks.some(
      (b) => b.type === 'columns' || b.type === 'database' || (b.type === 'table' && b.fitPageWidth),
    )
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
      className={
        'nt-sheet' +
        (wide || home ? ' nt-wide' : '') +
        (banner ? ' nt-covered' : '') +
        (data?.smallText ? ' nt-small-text' : '')
      }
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
          <Blocks blocks={blocks} ctx={{ ...navigation, appearance, headings, pageUrl: page.url }} />
        </div>
      </article>
      <Outline headings={headings} />
    </main>
  )
}
