import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Layers,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Unlink,
} from 'lucide-react'
import type { Draft, Note } from '../shared/model'
import type { NotionPage, NotionSpace } from '../shared/notion'
import type { Space } from '../shared/spaces'
import { ApiError, errorText, request } from './api'
import { Brand, Dialog, IconButton, pathTo } from './ui'
import { Markdown } from './Markdown'
import { PageTree, usePages } from './NotionPages'
import './Spaces.css'

type LocalList = { spaces: Space[]; canPick: boolean }
type NotionList = { spaces: NotionSpace[]; oauth: boolean }
type Content = { markdown: string; truncated: boolean }
type Close = { close: () => void }

const spaceParam = (key: 'space' | 'notion') => new URLSearchParams(location.search).get(key)
const localUrl = (space: Space) =>
  space.kind === 'default' ? '/' : '/?space=' + encodeURIComponent(space.id)
const notionUrl = (space: NotionSpace) => '/?notion=' + encodeURIComponent(space.id)
const kindName = { default: 'KIVO 기본', local: 'KIVO', obsidian: 'Obsidian' }

function useGet<T>(path: string) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ data?: T; error?: Error }>({})
  useEffect(() => {
    let active = true
    request<T>(path).then(
      (data) => active && setResult({ data }),
      (error) => active && setResult({ error }),
    )
    return () => {
      active = false
    }
  }, [path, revision])
  function refresh() {
    setResult({})
    setRevision((v) => v + 1)
  }
  return { ...result, refresh }
}

function Failure({ error, retry }: { error: Error; retry?: () => void }) {
  const expired = error instanceof ApiError && error.status === 401
  return (
    <div role="alert" className="space-error">
      {expired ? (
        <>
          로그인이 만료됐습니다.{' '}
          <a className="link" href="/">
            첫 화면에서 다시 로그인
          </a>
        </>
      ) : (
        <>
          {errorText(error)}{' '}
          {retry && (
            <button type="button" className="link" onClick={retry}>
              다시 시도
            </button>
          )}
        </>
      )}
    </div>
  )
}

function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  async function run(action: () => Promise<void>) {
    if (busy) return
    setError(undefined)
    setBusy(true)
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err : new Error(errorText(err)))
    } finally {
      setBusy(false)
    }
  }
  return { busy, run, error, clear: () => setError(undefined) }
}

function SpaceRow({
  selected,
  label,
  icon,
  name,
  open,
  disconnect,
}: {
  selected: boolean
  label: string
  icon: ReactNode
  name: string
  open: () => void
  disconnect?: () => void
}) {
  return (
    <div className="space-row">
      <button
        className={'nav-item' + (selected ? ' chosen' : '')}
        title={name}
        aria-current={selected || undefined}
        onClick={open}
      >
        {icon}
        <span>{name}</span>
        <small>{label}</small>
        {selected && <Check />}
      </button>
      {disconnect && (
        <IconButton label={name + ' 연결 해제'} onClick={disconnect}>
          <Unlink />
        </IconButton>
      )}
    </div>
  )
}

type Panel = 'list' | 'new' | 'notion' | NotionSpace

export function SpaceDialog({ close, canPick }: Close & { canPick: boolean }) {
  const local = useGet<LocalList>('spaces')
  const notion = useGet<NotionList>('notion/spaces')
  const [panel, setPanel] = useState<Panel>('list')
  const [name, setName] = useState('')
  const token = useRef<HTMLInputElement>(null)
  const { busy, run, error, clear } = useAction()
  const current = spaceParam('notion')
  const selected = spaceParam('space')
  const connecting = panel === 'notion'
  const titles = { list: '워크스페이스', new: '새 워크스페이스', notion: 'Notion 계정 연결' }
  const title = typeof panel === 'object' ? 'Notion 연결 해제' : titles[panel]
  function show(next: Panel) {
    clear()
    setName('')
    setPanel(next)
  }
  function dismiss() {
    if (busy) return
    if (panel === 'list') close()
    else show('list')
  }

  async function create() {
    const space = await request<Space>('spaces', { name: name.trim() })
    location.assign(localUrl(space))
  }
  async function pickFolder() {
    const space = await request<Space>('folder', {})
    location.assign(localUrl(space))
  }
  async function connect() {
    const value = token.current!.value.trim()
    token.current!.value = ''
    if (!value) throw new Error('개인 액세스 토큰을 입력하세요.')
    const space = await request<NotionSpace>('notion/connect', {
      token: value,
      name: name.trim() || undefined,
    })
    location.assign(notionUrl(space))
  }
  async function authorize() {
    token.current!.value = ''
    const { url } = await request<{ url: string }>('notion/authorize', {})
    const target = new URL(url)
    if (target.protocol !== 'https:' || !/^((www|api)\.)?notion\.(so|com)$/.test(target.hostname))
      throw new Error('Notion 로그인 주소를 확인할 수 없습니다.')
    location.assign(url)
  }
  async function disconnect(space: NotionSpace) {
    await request('notion/disconnect', { id: space.id })
    if (current === space.id) location.assign('/')
    else {
      notion.refresh()
      show('list')
    }
  }

  return (
    <Dialog key={title} title={title} close={dismiss}>
      {panel === 'list' ? (
        <fieldset className="space-menu" disabled={busy}>
          <div className="space-list">
            {local.data?.spaces.map((space) => {
              const active = !current && (selected ? space.id === selected : space.kind === 'default')
              return (
                <SpaceRow
                  key={space.id}
                  name={space.name}
                  selected={active}
                  icon={space.kind === 'obsidian' ? <FolderOpen /> : <Layers />}
                  label={kindName[space.kind]}
                  open={active ? close : () => location.assign(localUrl(space))}
                />
              )
            })}
            {local.error && <Failure error={local.error} retry={local.refresh} />}
            {notion.data?.spaces.map((space) => (
              <SpaceRow
                key={space.id}
                name={space.name}
                selected={space.id === current}
                icon={<BookOpen />}
                label="Notion"
                open={space.id === current ? close : () => location.assign(notionUrl(space))}
                disconnect={() => show(space)}
              />
            ))}
            {notion.error && <Failure error={notion.error} retry={notion.refresh} />}
            {((!local.data && !local.error) || (!notion.data && !notion.error)) && (
              <p role="status">워크스페이스를 불러오는 중…</p>
            )}
          </div>
          <button className="nav-item" onClick={() => show('new')}>
            <Plus />새 워크스페이스
          </button>
          {canPick && local.data?.canPick && (
            <button className="nav-item space-folder" onClick={() => run(pickFolder)}>
              <FolderPlus />
              <span>
                {busy ? '폴더 선택 중…' : 'Obsidian 폴더 연결'}
                <small>원본 파일을 직접 열고 편집합니다.</small>
              </span>
            </button>
          )}
          <button className="nav-item" onClick={() => show('notion')}>
            <BookOpen />
            Notion 계정 연결
          </button>
          {error && <Failure error={error} />}
        </fieldset>
      ) : typeof panel === 'object' ? (
        <div className="space-form">
          <p>
            <strong>{panel.name}</strong> 연결을 해제할까요? Notion 원본과 저장한 사본은 그대로 남습니다.
          </p>
          {error && <Failure error={error} />}
          <div className="actions">
            <button className="outline" data-focus onClick={dismiss} disabled={busy}>
              취소
            </button>
            <button
              className="primary delete"
              disabled={busy}
              onClick={() => run(() => disconnect(panel))}
            >
              {busy ? '해제 중…' : '연결 해제'}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="fields space-form"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault()
            void run(connecting ? connect : create)
          }}
        >
          {connecting && (
            <>
              <p>
                <a
                  className="link"
                  href="https://www.notion.so/developers/tokens"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Notion 토큰 발급 페이지
                  <ArrowUpRight />
                </a>
                에서 워크스페이스를 고르고 Notion API 권한으로 토큰을 만드세요.
              </p>
              <label>
                개인 액세스 토큰 (PAT)
                <input
                  ref={token}
                  data-focus
                  required
                  type="password"
                  autoComplete="off"
                  disabled={busy}
                  placeholder="발급받은 토큰 붙여넣기"
                />
              </label>
            </>
          )}
          <label>
            {connecting ? '표시 이름 (선택)' : '워크스페이스 이름'}
            <input
              data-focus={!connecting || undefined}
              required={!connecting}
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              placeholder={connecting ? 'Notion 워크스페이스 이름 사용' : '연구 노트'}
            />
          </label>
          {connecting && (
            <p>
              Notion 페이지는 읽기 전용입니다. 토큰은 KIVO 서버가 실행되는 동안 메모리에만 보관합니다.
            </p>
          )}
          {error && <Failure error={error} />}
          <div className="actions">
            {connecting && notion.data?.oauth && (
              <button type="button" className="link" disabled={busy} onClick={() => run(authorize)}>
                Notion 로그인으로 연결
              </button>
            )}
            <button className="outline" type="button" disabled={busy} onClick={dismiss}>
              취소
            </button>
            <button className="primary" disabled={busy || (!connecting && !name.trim())}>
              {connecting ? (busy ? '연결 중…' : '연결') : busy ? '만드는 중…' : '만들기'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

function CopyDialog({
  page,
  content,
  spaces,
  close,
}: Close & {
  page: NotionPage
  content: Content
  spaces: Space[]
}) {
  const [title, setTitle] = useState(
    () =>
      page.title
        .trim()
        .replace(/[\\/\x00-\x1f]+/g, ' ')
        .replace(/^\.+|\.md$/gi, '')
        .trim() || '제목 없음',
  )
  const [id, setId] = useState(() => (spaces.find((s) => s.kind === 'default') ?? spaces[0]).id)
  const { busy, run, error } = useAction()
  const dismiss = () => {
    if (!busy) close()
  }

  async function save() {
    const draft: Draft = {
      title: title.trim().replace(/\.md$/i, ''),
      body: content.markdown,
      folder: '',
      tags: [],
      cover: '',
      favorite: false,
    }
    const note = await request<Note>('notes?space=' + encodeURIComponent(id), draft)
    location.assign(localUrl(spaces.find((s) => s.id === id)!) + '#' + pathTo(note.id))
  }
  return (
    <Dialog title="KIVO에 사본 저장" close={dismiss}>
      <form
        className="fields space-form"
        onSubmit={(e) => {
          e.preventDefault()
          void run(save)
        }}
      >
        <label>
          저장할 워크스페이스
          <select data-focus value={id} onChange={(e) => setId(e.target.value)} disabled={busy}>
            {spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name} · {kindName[space.kind]}
              </option>
            ))}
          </select>
        </label>
        <label>
          문서 제목
          <input required disabled={busy} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <p>
          {content.truncated ? '불러온 부분만' : '현재 페이지를'} .md 파일로 저장합니다. Notion과
          동기화되지 않습니다.
        </p>
        {error && <Failure error={error} />}
        <div className="actions">
          <button type="button" className="outline" disabled={busy} onClick={dismiss}>
            취소
          </button>
          <button className="primary" disabled={busy || !title.trim()}>
            {busy ? '저장 중…' : '사본 저장'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function ReadOnlyPage({
  page,
  space,
  path,
  spaces,
  menu,
  links,
  onLink,
}: {
  page: NotionPage
  space: NotionSpace
  path: string
  spaces: Space[]
  menu: ReactNode
  links: Map<string, NotionPage>
  onLink: (target: string) => void
}) {
  const { data, error, refresh } = useGet<Content>(path + '/' + encodeURIComponent(page.id))
  const [copying, setCopying] = useState(false)
  const loading = !data && !error
  const title = page.title || '제목 없음'
  return (
    <>
      <header className="bar">
        {menu}
        <div className="crumb">
          <BookOpen />
          <span>{title}</span>
        </div>
        <div className="bar-actions">
          <IconButton label="페이지 새로고침" disabled={loading} onClick={refresh}>
            <RefreshCw />
          </IconButton>
          {/^https:\/\//i.test(page.url) && (
            <a
              className="icon"
              href={page.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Notion 원본 열기"
              title="Notion 원본 열기"
            >
              <ExternalLink />
            </a>
          )}
          <button
            className="outline edit"
            aria-label="KIVO에 사본 저장"
            title="KIVO에 사본 저장"
            disabled={!data || !spaces.length}
            onClick={() => setCopying(true)}
          >
            <Copy />
            <span>사본 저장</span>
          </button>
        </div>
      </header>
      <main>
        <article>
          <div className="doc-title">
            <h1>{title}</h1>
          </div>
          <div className="metadata">
            <span>Notion · {space.name} · 읽기 전용</span>
          </div>
          {loading && (
            <p className="notion-loading" role="status">
              본문을 불러오는 중…
            </p>
          )}
          {error && <Failure error={error} retry={refresh} />}
          {data?.truncated && (
            <p role="status" className="warning">
              페이지 일부만 불러왔습니다. 전체 내용은 Notion에서 확인하세요.
            </p>
          )}
          {data &&
            (data.markdown.trim() ? (
              <fieldset className="notion-content" disabled>
                <Markdown
                  body={data.markdown}
                  editing={false}
                  titles={[]}
                  hasLink={(target) => links.has(target.normalize())}
                  onLink={onLink}
                  onChange={() => {}}
                />
              </fieldset>
            ) : (
              <p className="notion-empty">내용이 없는 페이지입니다.</p>
            ))}
        </article>
      </main>
      {copying && data && (
        <CopyDialog page={page} content={data} spaces={spaces} close={() => setCopying(false)} />
      )}
    </>
  )
}

const mobile = () => matchMedia('(max-width: 760px)').matches

function NotionWorkspace({
  space,
  local,
  switchSpace,
}: {
  space: NotionSpace
  local: ReturnType<typeof useGet<LocalList>>
  switchSpace: () => void
}) {
  const path = 'notion/' + encodeURIComponent(space.id) + '/pages'
  const list = usePages(path)
  const links = useMemo(() => new Map(list.pages.map((p) => [p.title.normalize(), p])), [list.pages])
  const [selected, setSelected] = useState<string>()
  const page = list.pages.find((entry) => entry.id === selected) ?? list.pages[0]
  const [left, setLeft] = useState(() => !mobile())
  const [compact, setCompact] = useState(mobile)
  const closeButton = useRef<HTMLButtonElement>(null)
  const openButton = useRef<HTMLButtonElement>(null)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    const media = matchMedia('(max-width: 760px)')
    function resize() {
      setCompact(media.matches)
      setLeft(!media.matches)
    }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])

  function toggle(open: boolean) {
    setLeft(open)
    requestAnimationFrame(() => {
      const target = open ? closeButton : openButton
      target.current?.focus()
    })
  }
  function select(entry: NotionPage) {
    setSelected(entry.id)
    setMissing(false)
    if (compact && left) toggle(false)
  }
  function follow(target: string) {
    const entry = links.get(target.normalize())
    if (entry) select(entry)
    else setMissing(true)
  }
  const menu = !left && (
    <IconButton label="사이드바 열기" ref={openButton} onClick={() => toggle(true)}>
      <PanelLeftOpen className="desktop" />
      <Menu className="phone" />
    </IconButton>
  )
  const failed = list.error && <Failure error={list.error} retry={list.loadMore} />
  return (
    <div className={'app notion' + (left ? ' left-open' : '')}>
      {left && (
        <button
          className="shade left-shade"
          aria-label="탐색기 닫기"
          tabIndex={-1}
          onClick={() => toggle(false)}
        />
      )}
      <aside
        className="library"
        hidden={!left}
        aria-label="문서 탐색"
        onKeyDown={(e) => {
          if (e.key === 'Escape') toggle(false)
        }}
      >
        <div className="brand-line between">
          <Brand />
          <IconButton label="사이드바 닫기" ref={closeButton} onClick={() => toggle(false)}>
            <PanelLeftClose />
          </IconButton>
        </div>
        <div className="nav-main">
          <button
            className="vault"
            title="워크스페이스 전환"
            aria-haspopup="dialog"
            aria-label={'워크스페이스 전환 · ' + space.name}
            onClick={switchSpace}
          >
            <BookOpen />
            <span>{space.name}</span>
            <ChevronDown />
          </button>
        </div>
        <PageTree list={list} selected={page?.id} select={select} />
        {list.error && (page || compact) && <div className="nav-footer">{failed}</div>}
      </aside>
      <div className="desk" inert={left && compact}>
        {local.error && (
          <div className="warning">
            <Failure error={local.error} retry={local.refresh} />
          </div>
        )}
        {missing && (
          <div className="warning" role="status">
            불러온 페이지에서 링크를 찾을 수 없습니다.
            <button onClick={() => setMissing(false)}>닫기</button>
          </div>
        )}
        {page ? (
          <ReadOnlyPage
            key={page.id}
            page={page}
            space={space}
            path={path}
            spaces={local.data?.spaces ?? []}
            menu={menu}
            links={links}
            onLink={follow}
          />
        ) : (
          <>
            <header className="bar">
              {menu}
              <div className="crumb">
                <span>{space.name}</span>
              </div>
            </header>
            <main>
              <section className="empty">
                <BookOpen />
                {list.busy ? (
                  <p role="status">페이지를 불러오는 중…</p>
                ) : (
                  failed || (
                    <>
                      <p>열 수 있는 Notion 페이지가 없습니다.</p>
                      <button className="outline" onClick={list.more ? list.loadMore : list.refresh}>
                        {list.more ? '페이지 더 불러오기' : '목록 새로고침'}
                      </button>
                    </>
                  )
                )}
                {!list.busy && (
                  <button className="link" onClick={switchSpace}>
                    워크스페이스 전환
                  </button>
                )}
              </section>
            </main>
          </>
        )}
      </div>
    </div>
  )
}

export function NotionView() {
  const local = useGet<LocalList>('spaces')
  const notion = useGet<NotionList>('notion/spaces')
  const [dialog, setDialog] = useState(false)
  const current = spaceParam('notion')
  const space = notion.data?.spaces.find((s) => s.id === current)
  const switchSpace = () => setDialog(true)
  return (
    <>
      {space ? (
        <NotionWorkspace space={space} local={local} switchSpace={switchSpace} />
      ) : (
        <main className="access notion-access">
          <Brand />
          {notion.error ? (
            <Failure error={notion.error} retry={notion.refresh} />
          ) : notion.data ? (
            <p>Notion 연결이 만료되었거나 워크스페이스를 찾을 수 없습니다.</p>
          ) : (
            <p role="status">워크스페이스를 불러오는 중…</p>
          )}
          {notion.data && (
            <button className="primary" onClick={switchSpace}>
              워크스페이스 연결 또는 전환
            </button>
          )}
          <a className="link" href="/">
            KIVO 첫 화면으로
          </a>
        </main>
      )}
      {dialog && <SpaceDialog canPick={!!local.data?.canPick} close={() => setDialog(false)} />}
    </>
  )
}
