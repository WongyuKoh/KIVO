import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  CloudCheck,
  CloudOff,
  Copy,
  Download,
  Ellipsis,
  FilePenLine,
  FileText,
  Folder,
  Menu,
  PanelLeftOpen,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Check,
} from 'lucide-react'
import { asDraft, type Draft, type Note } from '../shared/model'
import { connections, linkIndex, fullName } from '../shared/links'
import { useWorkspace } from './workspace'
import { Markdown } from './Markdown'
import { Assistant } from './Assistant'
import { Graph } from './Graph'
import { ListView, Sidebar } from './Library'
import { Brand, compare, copyText, Dialog, formatDate, IconButton, pathTo } from './ui'
import { DocumentDialog, Login, SearchDialog, Settings } from './Dialogs'
import { apiUrl, errorText } from './api'
import { SpaceDialog } from './Spaces'
import { MountDialog } from './MountDialog'
import { changeKivoServer, isKivoApp } from './platform'
const BlockEditor = lazy(() => import('./BlockEditor'))

const blank: Draft = { title: '', folder: '', tags: [], favorite: false, body: '', cover: '' }
const mobile = () => window.matchMedia('(max-width: 760px)').matches
const narrow = () => window.matchMedia('(max-width: 1130px)').matches
const currentRoute = () => location.hash.slice(1)
const decode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return ''
  }
}
type Modal = 'new' | 'properties' | 'search' | 'trash' | 'settings' | 'spaces' | 'mounts' | null

export function App() {
  const ws = useWorkspace()
  const [route, setRoute] = useState(currentRoute)
  const [reveal] = useState(() => new URLSearchParams(location.search).get('reveal') ?? '')
  const [left, setLeft] = useState(() => !mobile() || Boolean(reveal))
  const [right, setRight] = useState(() => !narrow())
  const [retryNotion, setRetryNotion] = useState(() =>
    new URLSearchParams(location.search).has('notionError'),
  )
  const [modal, setModal] = useState<Modal>(null)
  const [editing, setEditing] = useState(false)
  const [source, setSource] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [more, setMore] = useState(false)
  const [draft, setDraft] = useState(blank)
  const [toast, setToast] = useState('')
  const timer = useRef<number>(0)
  const menu = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLElement>(null)
  const notes = useMemo(
    () => (ws.data?.notes ?? []).filter((n) => !n.trashed).sort((a, b) => compare(a.title, b.title)),
    [ws.data],
  )
  const edges = useMemo(() => connections(notes), [notes])
  const find = useMemo(() => linkIndex(notes), [notes])
  const choices = useMemo(() => {
    const names = new Set<string>()
    const repeated = new Set<string>()
    for (const n of notes) {
      if (names.has(n.title)) repeated.add(n.title)
      names.add(n.title)
    }
    return notes.map((n) => (repeated.has(n.title) ? fullName(n) : n.title))
  }, [notes])
  const saved = notes.find((n) => pathTo(n.id) === route)
  const note = ws.pending ?? saved
  const tag = route.startsWith('tag/') ? decode(route.slice(4)) : ''
  const title =
    note?.title ??
    (route === 'trash' ? '휴지통' : route === 'graph' ? '그래프 뷰' : tag ? '#' + tag : '모든 문서')

  function notify(text: string) {
    window.clearTimeout(timer.current)
    setToast(text)
    timer.current = window.setTimeout(() => setToast(''), 3500)
  }
  async function flush() {
    if (uploading) {
      notify('첨부파일을 저장한 뒤 다시 시도하세요.')
      return false
    }
    return ws.flush()
  }
  async function manage(view: 'spaces' | 'mounts') {
    if (await flush()) setModal(view)
    else closeOverlays()
  }
  function closeOverlays() {
    setModal(null)
    setMore(false)
    if (mobile()) setLeft(false)
    if (narrow()) setRight(false)
  }
  function openRoute(path: string, edit = false, historyMode: 'push' | 'replace' | 'pop' = 'push') {
    if (historyMode !== 'pop' && currentRoute() !== path)
      history[historyMode === 'push' ? 'pushState' : 'replaceState'](null, '', '#' + path)
    setRoute(path)
    setSource(false)
    setEditing(edit)
    closeOverlays()
    scroller.current?.scrollTo(0, 0)
  }
  async function go(path: string) {
    if (await flush()) openRoute(path)
    else closeOverlays()
  }
  function create(folder = '', title = '') {
    setDraft({ ...blank, folder, title })
    setModal('new')
    setMore(false)
  }
  function properties() {
    if (note) {
      setDraft(asDraft(note))
      setModal('properties')
      setMore(false)
    }
  }
  function linked(target: string) {
    const other = find(target, note?.folder ?? '')
    if (other) void go(pathTo(other.id))
    else {
      const parts = target.split('#')[0].replace(/\.md$/i, '').split('/')
      const name = parts.pop() ?? ''
      create(parts.length ? parts.filter((p) => p !== '.' && p !== '..').join('/') : note?.folder, name)
    }
  }
  async function changeMode() {
    if (editing && !(await flush())) return
    setSource(false)
    setEditing(!editing)
    scroller.current?.scrollTo(0, 0)
  }
  useEffect(() => {
    if (!ws.data || route || ws.pending) return
    const start = notes.find((n) => n.title === 'KIVO 사용 가이드') ?? notes[0]
    openRoute(start ? pathTo(start.id) : 'all', false, 'replace')
  }, [ws.data, route])
  useEffect(() => {
    document.title = title + ' · KIVO'
  }, [title])
  useEffect(() => {
    const resized = () => {
      setLeft(!mobile())
      setRight(!narrow())
    }
    const breaks = [window.matchMedia('(max-width: 760px)'), window.matchMedia('(max-width: 1130px)')]
    breaks.forEach((m) => m.addEventListener('change', resized))
    return () => breaks.forEach((m) => m.removeEventListener('change', resized))
  }, [])
  useEffect(() => {
    const back = async () => {
      if (await flush()) openRoute(currentRoute(), false, 'pop')
      else history.replaceState(null, '', '#' + route)
    }
    const key = (e: KeyboardEvent) => {
      if (ws.login || !ws.data || modal || retryNotion) return
      if (e.key === 'Escape') closeOverlays()
      if (e.metaKey || e.ctrlKey) {
        if (e.key === 'k') {
          e.preventDefault()
          setModal('search')
        }
        if (e.key === 's') {
          e.preventDefault()
          void ws.flush()
        }
        if (e.key === 'e' && note) {
          e.preventDefault()
          void changeMode()
        }
      }
    }
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setMore(false)
    }
    window.addEventListener('popstate', back)
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('popstate', back)
      window.removeEventListener('keydown', key)
      window.removeEventListener('pointerdown', outside)
    }
  })
  useEffect(() => {
    const url = new URL(location.href)
    if (url.searchParams.has('reveal')) {
      url.searchParams.delete('reveal')
      history.replaceState(null, '', url)
    }
    if (url.searchParams.has('notionError')) {
      url.searchParams.delete('notionError')
      history.replaceState(null, '', url)
    }
  }, [])
  if (ws.login) return <Login done={ws.refresh} />
  if (!ws.data)
    return (
      <div className="access">
        <Brand />
        {ws.offline ? (
          <>
            <p role="alert">{ws.offline}</p>
            {new URLSearchParams(location.search).has('space') && (
              <a href="/" className="link">
                기본 워크스페이스로 돌아가기
              </a>
            )}
            <button className="outline" onClick={ws.refresh}>
              다시 시도
            </button>
            {isKivoApp() && (
              <button className="outline" onClick={() => changeKivoServer()}>
                연결 서버 변경
              </button>
            )}
          </>
        ) : (
          <span>문서를 불러오는 중…</span>
        )}
      </div>
    )
  const data = ws.data
  const restore = async (n: Note) => {
    try {
      await ws.trash(n, false)
      notify(n.title + ' 문서를 복원했습니다.')
    } catch (err) {
      notify(errorText(err))
    }
  }
  return (
    <div className={'app ' + (left ? 'left-open ' : '') + (right && note ? 'right-open' : '')}>
      {left && (
        <>
          <button className="shade left-shade" aria-label="탐색기 닫기" onClick={() => setLeft(false)} />
          <Sidebar
            notes={notes}
            folderName={data.folder}
            reveal={reveal}
            mounts={data.mounts}
            spaces={() => manage('spaces')}
            connect={data.canPick ? () => manage('mounts') : undefined}
            route={route}
            current={note}
            close={() => setLeft(false)}
            create={create}
            go={go}
            search={() => setModal('search')}
            settings={() => setModal('settings')}
          />
        </>
      )}
      <div className="desk">
        <header className="bar">
          {!left && (
            <IconButton label="사이드바 열기" onClick={() => setLeft(true)}>
              <PanelLeftOpen className="desktop" />
              <Menu className="phone" />
            </IconButton>
          )}
          <div className="crumb">
            {note && (
              <>
                <Folder />
                <button onClick={() => go('all')}>{note.folder || '내 문서'}</button>
                <ChevronRight />
              </>
            )}
            <span>{title}</span>
          </div>
          <div className="bar-actions">
            <IconButton label="검색 열기" className="phone" onClick={() => setModal('search')}>
              <Search />
            </IconButton>
            {note && (
              <>
                <span className="save-state" role="status">
                  {ws.saveError || ws.offline ? <CloudOff /> : <CloudCheck />}
                  {ws.saveError
                    ? '저장 실패'
                    : ws.offline
                      ? '연결 끊김'
                      : ws.pending
                        ? '저장 중…'
                        : '저장됨'}
                </span>
                <IconButton
                  label={note.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
                  onClick={() => ws.change(note, { favorite: !note.favorite })}
                >
                  <Star className={note.favorite ? 'gold' : ''} />
                </IconButton>
                <button
                  className={editing ? 'primary edit' : 'outline edit'}
                  aria-label={editing ? '완료' : '편집'}
                  disabled={uploading}
                  onClick={changeMode}
                >
                  {editing ? <Check /> : <Pencil />}
                  <span>{editing ? '완료' : '편집'}</span>
                </button>
                <div className="more" ref={menu}>
                  <IconButton label="더 보기" aria-expanded={more} onClick={() => setMore(!more)}>
                    <Ellipsis />
                  </IconButton>
                  {more && (
                    <div className="menu">
                      <button onClick={properties}>
                        <SlidersHorizontal />
                        문서 속성
                      </button>
                      <button
                        onClick={async () => {
                          setMore(false)
                          try {
                            await copyText(location.href)
                            notify('문서 링크를 복사했습니다.')
                          } catch (err) {
                            notify(errorText(err))
                          }
                        }}
                      >
                        <Copy />
                        링크 복사
                      </button>
                      <button
                        onClick={async () => {
                          setMore(false)
                          if (!(await flush())) return
                          const anchor = document.createElement('a')
                          anchor.download = note.title + '.md'
                          anchor.href = apiUrl('notes/' + encodeURIComponent(note.id) + '/raw')
                          anchor.click()
                        }}
                      >
                        <Download />
                        마크다운 다운로드
                      </button>
                      <button
                        className="danger"
                        onClick={() => {
                          setMore(false)
                          setModal('trash')
                        }}
                      >
                        <Trash2 />
                        휴지통으로 이동
                      </button>
                    </div>
                  )}
                </div>
                {!right && (
                  <IconButton
                    label="AI 질문 및 문서 정보"
                    className="show-tools"
                    onClick={() => setRight(true)}
                  >
                    <Sparkles />
                  </IconButton>
                )}
              </>
            )}
          </div>
        </header>
        {ws.saveError ? (
          <div className="warning" role="alert">
            <span>{ws.saveError} 현재 편집 내용은 이 탭에 남아 있습니다.</span>
            <button disabled={ws.saving} onClick={() => ws.flush()}>
              다시 저장
            </button>
            <button
              disabled={ws.saving}
              onClick={async () => {
                try {
                  const copy = await ws.copyPending()
                  openRoute(pathTo(copy.id))
                } catch (err) {
                  notify(errorText(err))
                }
              }}
            >
              사본으로 저장
            </button>
            <button
              onClick={() => {
                if (confirm('이 탭의 저장되지 않은 변경을 버리고 원본을 다시 열까요?')) ws.discard()
              }}
            >
              변경 버리기
            </button>
          </div>
        ) : ws.offline ? (
          <div className="warning">
            {ws.offline}
            <button onClick={ws.refresh}>다시 연결</button>
            {isKivoApp() && <button onClick={() => changeKivoServer()}>연결 서버 변경</button>}
          </div>
        ) : null}
        <main ref={scroller}>
          {note ? (
            <article key={note.id}>
              <div className="doc-title">
                <h1 onDoubleClick={properties}>{note.title}</h1>
                <IconButton label="제목과 태그 수정" onClick={properties}>
                  <FilePenLine />
                </IconButton>
              </div>
              <div className="metadata">
                {note.tags.map((t, i) => (
                  <button
                    key={t}
                    className={'tag t' + (i % 4)}
                    onClick={() => go('tag/' + encodeURIComponent(t))}
                  >
                    #{t}
                  </button>
                ))}
                {!note.tags.length && (
                  <button className="link" onClick={properties}>
                    <Plus />
                    태그 추가
                  </button>
                )}
                <span>{formatDate(note.updated)} 수정</span>
              </div>
              {editing && !source ? (
                <Suspense fallback={<p role="status">편집기를 여는 중…</p>}>
                  <BlockEditor
                    body={note.body}
                    folder={note.folder}
                    titles={choices}
                    onChange={(body) => ws.change(note, { body })}
                    source={() => setSource(true)}
                    uploading={setUploading}
                  />
                </Suspense>
              ) : note.body || editing ? (
                <>
                  {editing && (
                    <div className="source-toggle">
                      <button onClick={() => setSource(false)}>블록 편집</button>
                    </div>
                  )}
                  <Markdown
                    folder={note.folder}
                    body={note.body}
                    editing={editing}
                    titles={choices}
                    hasLink={(target) => Boolean(find(target, note.folder))}
                    onLink={linked}
                    onChange={(body) => ws.change(note, { body })}
                  />
                </>
              ) : (
                <button className="empty" onClick={changeMode}>
                  <Pencil />빈 문서에 글을 써 보세요.
                </button>
              )}
            </article>
          ) : route === 'graph' ? (
            <Graph notes={notes} edges={edges} go={go} />
          ) : route.startsWith('note/') ? (
            <div className="empty">
              <FileText />
              문서를 찾을 수 없습니다.
              <button className="outline" onClick={() => go('all')}>
                모든 문서 열기
              </button>
            </div>
          ) : (
            <ListView
              key={route}
              title={title}
              create={() => create()}
              go={go}
              restore={route === 'trash' ? restore : undefined}
              notes={
                route === 'trash'
                  ? data.notes.filter((n) => n.trashed)
                  : tag
                    ? notes.filter((n) => n.tags.includes(tag))
                    : notes
              }
            />
          )}
        </main>
      </div>
      {note && right && (
        <>
          <button
            className="shade right-shade"
            aria-label="보조 패널 닫기"
            onClick={() => setRight(false)}
          />
          <Assistant
            key={note.id}
            note={note}
            notes={notes.map((n) => (n.id === note.id ? note : n))}
            ai={data.ai}
            edges={edges}
            go={go}
            flush={flush}
            settings={() => setModal('settings')}
            close={() => setRight(false)}
            notify={notify}
            justSaved={ws.justSaved}
            jump={(i) => {
              if (uploading) return
              setEditing(false)
              if (narrow()) setRight(false)
              requestAnimationFrame(() =>
                document.getElementById('section-' + i)?.scrollIntoView({ block: 'start' }),
              )
            }}
          />
        </>
      )}
      {modal === 'search' && <SearchDialog notes={notes} close={() => setModal(null)} go={go} />}
      {(modal === 'spaces' || retryNotion) && (
        <SpaceDialog
          retryNotion={retryNotion}
          canPick={data.canPick}
          close={() => {
            setRetryNotion(false)
            setModal(null)
          }}
        />
      )}
      {modal === 'mounts' && <MountDialog close={() => setModal(null)} refresh={ws.refresh} />}
      {modal === 'settings' && (
        <Settings
          spaces={() => manage('spaces')}
          data={data}
          flush={flush}
          close={() => setModal(null)}
        />
      )}
      {(modal === 'new' || modal === 'properties') && (
        <DocumentDialog
          mounts={data.mounts}
          initial={draft}
          edit={modal === 'properties'}
          notes={notes}
          close={() => setModal(null)}
          submit={async (fields) => {
            if (!(await flush())) {
              closeOverlays()
              return
            }
            if (modal === 'new') {
              const created = await ws.create(fields)
              openRoute(pathTo(created.id), true)
            } else if (note) {
              ws.change(ws.justSaved(note), {
                title: fields.title,
                folder: fields.folder,
                tags: fields.tags,
              })
              closeOverlays()
              await flush()
            }
          }}
        />
      )}
      {modal === 'trash' && note && (
        <Dialog title="휴지통으로 이동할까요?" close={() => setModal(null)}>
          <p>‘{note.title}’ 문서는 휴지통에서 복원할 수 있습니다.</p>
          <div className="actions">
            <button className="outline" onClick={() => setModal(null)}>
              취소
            </button>
            <button
              className="primary delete"
              onClick={async () => {
                setModal(null)
                try {
                  if (!(await flush())) return
                  await ws.trash(ws.justSaved(note), true)
                  openRoute('all')
                  notify('휴지통으로 이동했습니다.')
                } catch (err) {
                  notify(errorText(err))
                }
              }}
            >
              이동
            </button>
          </div>
        </Dialog>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
