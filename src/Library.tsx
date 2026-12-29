import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Network,
  PanelLeftClose,
  Plus,
  Search,
  Settings2,
  Table2,
  Trash2,
  Star,
  Undo2,
  ArrowDownUp,
  FolderPlus,
  FolderSymlink,
  FilePlus2,
  X,
  BookOpen,
} from 'lucide-react'
import type { Note } from '../shared/model'
import { Brand, compare, formatDate, IconButton, pathTo } from './ui'

type Go = (route: string) => void
interface Navigation {
  folderName: string
  notes: Note[]
  route: string
  go: Go
  close: () => void
  search: () => void
  create: (folder?: string) => void
  settings: () => void
  spaces: () => void
  reveal: string
  mounts?: string[]
  connect?: () => void
  current?: Note
}

function treeFor(notes: Note[], mounts: string[] = []) {
  type Tree = { notes: Note[]; children: Map<string, Tree> }
  const root: Tree = { notes: [], children: new Map() }
  function branch(folder: string) {
    let node = root
    for (const name of folder.split('/').filter(Boolean)) {
      if (!node.children.has(name)) node.children.set(name, { notes: [], children: new Map() })
      node = node.children.get(name)!
    }
    return node
  }
  for (const folder of mounts) branch(folder)
  for (const note of notes) branch(note.folder).notes.push(note)
  return root
}

export function Sidebar({
  folderName,
  notes,
  route,
  current,
  go,
  create,
  search,
  settings,
  spaces,
  reveal,
  mounts,
  connect,
  close,
}: Navigation) {
  const [expanded, setExpanded] = useState(() => {
    const parts = reveal.split('/')
    return new Set(parts.map((_, i) => parts.slice(0, i + 1).join('/')))
  })
  const revealed = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    revealed.current?.scrollIntoView({ block: 'nearest' })
  }, [reveal])
  const [showStars, setShowStars] = useState(true)
  const [showFiles, setShowFiles] = useState(true)
  const [showTags, setShowTags] = useState(false)
  useEffect(() => {
    if (!current) return
    const parts = current.folder.split('/')
    setExpanded((prev) => new Set([...prev, ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))]))
  }, [current?.id, current?.folder])
  const toggle = (folder: string) =>
    setExpanded((old) => {
      const next = new Set(old)
      if (next.has(folder)) next.delete(folder)
      else next.add(folder)
      return next
    })
  const row = (note: Note, small = false) => (
    <button
      key={note.id}
      onClick={() => go(pathTo(note.id))}
      className={'nav-item file ' + (!small && note.id === current?.id ? 'chosen' : '')}
      title={note.title}
    >
      <FileText />
      <span>{note.title}</span>
    </button>
  )
  const tree = (node: ReturnType<typeof treeFor>, base = '') => (
    <>
      {[...node.children]
        .sort(([a], [b]) => compare(a, b))
        .map(([name, child]) => {
          const path = base ? base + '/' + name : name
          const open = expanded.has(path)
          return (
            <div key={path}>
              <div className="nav-item tree-line">
                <button
                  className="grow"
                  ref={path === reveal ? revealed : undefined}
                  onClick={() => toggle(path)}
                  aria-expanded={open}
                >
                  {open ? <ChevronDown /> : <ChevronRight />}
                  {mounts?.includes(path) ? (
                    <FolderSymlink className="opened" />
                  ) : open ? (
                    <FolderOpen className="opened" />
                  ) : (
                    <Folder />
                  )}
                  <span>{name}</span>
                </button>
                <IconButton label={path + '에 새 문서'} onClick={() => create(path)}>
                  <Plus />
                </IconButton>
              </div>
              {open && <div className="branch">{tree(child, path)}</div>}
            </div>
          )
        })}
      {node.notes.sort((a, b) => compare(a.title, b.title)).map((n) => row(n))}
    </>
  )
  const tags = [...new Set(notes.flatMap((n) => n.tags))].sort(compare)
  return (
    <aside className="library" aria-label="문서 탐색">
      <div className="brand-line between">
        <Brand />
        <IconButton label="사이드바 닫기" onClick={close}>
          <PanelLeftClose />
        </IconButton>
      </div>
      <div className="nav-main">
        <button className="vault" title="워크스페이스 전환" aria-haspopup="dialog" onClick={spaces}>
          <FolderOpen />
          <span>{folderName}</span>
          <ChevronDown />
        </button>
        <button className="primary new" onClick={() => create()}>
          <Plus aria-hidden="true" />
          <span>새 문서</span>
        </button>
        <button className="nav-item" onClick={search}>
          <Search />
          검색<kbd>⌘ K</kbd>
        </button>
        <button className={'nav-item ' + (route === 'all' ? 'chosen' : '')} onClick={() => go('all')}>
          <Table2 />
          모든 문서
        </button>
        <button
          className={'nav-item ' + (route === 'graph' ? 'chosen' : '')}
          onClick={() => go('graph')}
        >
          <Network />
          그래프 뷰
        </button>
      </div>
      <nav className="nav-scroll">
        {notes.some((n) => n.favorite) && (
          <>
            <button
              className="group-name"
              aria-expanded={showStars}
              onClick={() => setShowStars((x) => !x)}
            >
              즐겨찾기
              <ChevronDown />
            </button>
            {showStars &&
              notes
                .filter((n) => n.favorite)
                .sort((a, b) => compare(a.title, b.title))
                .map((n) => row(n, true))}
          </>
        )}
        <div className="between">
          <button
            className="group-name"
            aria-expanded={showFiles}
            onClick={() => setShowFiles((x) => !x)}
          >
            내 문서
            <ChevronDown />
          </button>
          <IconButton className="folder-add" label="새 폴더에 문서 만들기" onClick={() => create('/')}>
            <FolderPlus />
          </IconButton>
        </div>
        {showFiles && tree(treeFor(notes, mounts))}
        {tags.length > 0 && (
          <>
            <button
              className="group-name"
              aria-expanded={showTags}
              onClick={() => setShowTags((x) => !x)}
            >
              태그
              <ChevronDown />
            </button>
            {showTags &&
              tags.map((t) => (
                <button className="nav-item" key={t} onClick={() => go('tag/' + encodeURIComponent(t))}>
                  # {t}
                </button>
              ))}
          </>
        )}
      </nav>
      <div className="nav-footer">
        <button
          className={'nav-item ' + (route === 'trash' ? 'chosen' : '')}
          onClick={() => go('trash')}
        >
          <Trash2 />
          휴지통
        </button>
        {connect && (
          <button className="nav-item" onClick={connect}>
            <FolderSymlink />
            폴더 연결
          </button>
        )}
        <button className="nav-item" onClick={settings}>
          <Settings2 />
          설정
        </button>
      </div>
    </aside>
  )
}

export function filterNotes(notes: Note[], term: string) {
  const words = term.toLowerCase().trim().normalize().split(/\s+/)
  if (!term.trim()) return notes
  return notes.filter((n) => {
    const text = [n.title, n.folder, n.body, ...n.tags.map((t) => '#' + t)]
      .join(' ')
      .toLowerCase()
      .normalize()
    return words.every((w) => text.includes(w))
  })
}

export function ListView({
  title,
  notes,
  go,
  restore,
  create,
}: {
  title: string
  notes: Note[]
  go: Go
  restore?: (n: Note) => void
  create: () => void
}) {
  const [term, setTerm] = useState('')
  const [tag, setTag] = useState('')
  const [sort, setSort] = useState('date')
  const tags = [...new Set(notes.flatMap((n) => n.tags))].sort(compare)
  const rows = filterNotes(notes, term)
    .filter((n) => !tag || n.tags.includes(tag))
    .sort((a, b) =>
      sort === 'date'
        ? compare(b.updated, a.updated)
        : sort === 'folder'
          ? compare(a.folder, b.folder)
          : compare(a.title, b.title),
    )
  return (
    <section className="listing">
      <div className="between list-head">
        <h1>{title}</h1>
        {!restore && (
          <button className="primary" onClick={create}>
            <FilePlus2 />새 문서
          </button>
        )}
      </div>
      <div className="filters">
        <label className="search">
          <Search />
          <input
            aria-label="목록 검색"
            value={term}
            placeholder="제목, 본문, 태그 검색"
            onChange={(e) => setTerm(e.target.value)}
          />
          {term && (
            <IconButton label="검색 지우기" onClick={() => setTerm('')}>
              <X />
            </IconButton>
          )}
        </label>
        <select aria-label="태그 필터" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">모든 태그</option>
          {tags.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <label className="sort">
          <ArrowDownUp />
          <select aria-label="정렬" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="date">최근 수정순</option>
            <option value="name">제목순</option>
            <option value="folder">폴더순</option>
          </select>
        </label>
      </div>
      <div className="list-row labels">
        <span>문서 이름</span>
        <span>폴더</span>
        <span>태그</span>
        <span>{restore ? '복원' : '수정일'}</span>
      </div>
      {rows.map((n) => (
        <div key={n.id} className="list-row">
          {restore ? (
            <span>{n.title}</span>
          ) : (
            <button onClick={() => go(pathTo(n.id))}>
              <FileText />
              <span>{n.title}</span>
              {n.favorite && <Star className="gold" />}
            </button>
          )}
          <span>{n.folder || '내 문서'}</span>
          <span>{n.tags.map((t) => '#' + t).join(' ')}</span>
          {restore ? (
            <button className="link" onClick={() => restore(n)}>
              <Undo2 />
              복원
            </button>
          ) : (
            <time>{formatDate(n.updated)}</time>
          )}
        </div>
      ))}
      {!rows.length && (
        <div className="empty">
          <BookOpen />
          {term || tag
            ? '조건에 맞는 문서가 없습니다.'
            : restore
              ? '휴지통이 비었습니다.'
              : '아직 문서가 없습니다.'}
        </div>
      )}
    </section>
  )
}
