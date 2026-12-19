import { useState } from 'react'
import { FileText, FolderOpen, LogOut, Search, Sparkles, LockKeyhole } from 'lucide-react'
import { request, errorText } from './api'
import type { Draft, Note, Workspace } from '../shared/model'
import { Brand, Dialog, pathTo } from './ui'
import { filterNotes } from './Library'

type Close = { close: () => void }

export function Login({ done }: { done: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  return (
    <div className="access">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            await request('login', { password })
            done()
          } catch (err) {
            setError(errorText(err))
          }
        }}
      >
        <Brand />
        <h1>문서함 열기</h1>
        <label>
          비밀번호
          <input
            type="password"
            autoFocus
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="primary">
          <LockKeyhole />
          로그인
        </button>
      </form>
    </div>
  )
}

export function SearchDialog({
  notes,
  close,
  go,
}: Close & { notes: Note[]; go: (route: string) => void }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const results = filterNotes(notes, query)
    .sort((a, b) => Number(b.title.includes(query)) - Number(a.title.includes(query)))
    .slice(0, 60)
  return (
    <Dialog title="문서 검색" close={close} wide>
      <label className="search">
        <Search />
        <input
          data-focus
          placeholder="제목, 본문, #태그로 검색"
          value={query}
          aria-label="문서 검색어"
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !results.length) return
            if (e.key === 'Enter') go(pathTo(results[index].id))
            if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
              setIndex(next)
              document.getElementById('result-' + next)?.scrollIntoView({ block: 'nearest' })
            }
          }}
        />
      </label>
      <div className="hits">
        {results.map((n, i) => {
          const line =
            query && n.body.split('\n').find((l) => l.toLowerCase().includes(query.toLowerCase()))
          return (
            <button
              id={'result-' + i}
              className={index === i ? 'chosen' : ''}
              key={n.id}
              onClick={() => go(pathTo(n.id))}
            >
              <FileText />
              <span>
                {n.title}
                <small>
                  {n.folder || '내 문서'}
                  {line ? ' · ' + line : ''}
                </small>
              </span>
            </button>
          )
        })}
        {!results.length && <p>일치하는 문서가 없습니다.</p>}
      </div>
    </Dialog>
  )
}

export function DocumentDialog({
  notes,
  initial,
  edit,
  close,
  submit,
}: Close & { notes: Note[]; initial: Draft; edit: boolean; submit: (draft: Draft) => Promise<void> }) {
  const [title, setTitle] = useState(initial.title)
  const [tags, setTags] = useState(initial.tags.join(', '))
  const [folder, setFolder] = useState(initial.folder === '/' ? '' : initial.folder)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Dialog title={edit ? '문서 속성' : '새 문서'} close={close}>
      <form
        className="fields"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          try {
            await submit({
              ...initial,
              title: title.trim().replace(/\.md$/i, ''),
              folder: folder.trim(),
              tags: [
                ...new Set(
                  tags
                    .split(/[,，]/)
                    .map((t) => t.trim().replace(/^#/, ''))
                    .filter(Boolean),
                ),
              ],
            })
          } catch (err) {
            setError(errorText(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          문서 제목
          <input
            required
            data-focus={initial.folder !== '/' ? true : undefined}
            value={title}
            placeholder="제목을 입력하세요"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          폴더
          <input
            list="folders"
            data-focus={initial.folder === '/' ? true : undefined}
            value={folder}
            placeholder="루트 또는 새 폴더 경로"
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        <datalist id="folders">
          {[...new Set(notes.map((n) => n.folder))].filter(Boolean).map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <label>
          태그
          <input value={tags} placeholder="쉼표로 구분" onChange={(e) => setTags(e.target.value)} />
        </label>
        {edit && title !== initial.title && (
          <p>이름을 바꾸면 다른 문서의 기존 링크를 수정해야 할 수 있습니다.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="outline" onClick={close}>
            취소
          </button>
          <button type="submit" disabled={busy || !title.trim()} className="primary">
            {edit ? '저장' : '만들기'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function Settings({
  data,
  close,
  flush,
}: Close & { data: Workspace; flush: () => Promise<boolean> }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (action: string) => {
    if (!(await flush())) {
      close()
      return
    }
    setBusy(true)
    try {
      await request(action, {})
      location.replace(location.pathname)
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  return (
    <Dialog title="설정" close={close}>
      <section className="settings">
        <h3>
          <FolderOpen />
          {data.folder}
        </h3>
        <p>
          하위 폴더의 UTF-8 마크다운 파일을 직접 엽니다. 편집하거나 휴지통으로 옮기면 원본 파일에
          반영됩니다.
        </p>
        {data.canPick ? (
          <>
            <button className="outline" disabled={busy} onClick={() => run('folder')}>
              <FolderOpen />
              {busy ? '선택하는 중…' : '폴더 열기'}
            </button>
            <p>
              선택은 서버를 종료할 때까지 유지됩니다. 계속 사용하려면 서버의 <code>KIVO_VAULT</code>에
              폴더 경로를 지정하세요.
            </p>
          </>
        ) : (
          <p>
            서버의 <code>KIVO_VAULT</code>에 폴더 경로를 지정한 뒤 다시 시작하세요.
          </p>
        )}
        <h3>
          <Sparkles />
          AI 모델
        </h3>
        {data.ai.configured ? (
          <p>
            {data.ai.model} · {data.ai.host}
          </p>
        ) : (
          <>
            <p>
              서버의 <code>.env</code>에 OpenAI 호환 주소와 모델 이름을 넣고 다시 시작하세요. 인증이
              필요할 때만 <code>KIVO_AI_KEY</code>를 추가하세요.
            </p>
            <pre>KIVO_AI_BASE_URL=http://127.0.0.1:11434/v1{'\n'}KIVO_AI_MODEL=your-model</pre>
          </>
        )}
        <p>AI에게 보내기를 누르면 질문과 선택한 문서의 제목·본문이 지정한 모델 서버로 전달됩니다.</p>
        {data.protected && (
          <button className="outline" onClick={() => run('logout')}>
            <LogOut />
            로그아웃
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </Dialog>
  )
}
