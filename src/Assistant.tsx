import { useMemo, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  CirclePlus,
  Copy,
  FileText,
  ListTree,
  MessageSquareText,
  Search,
  Sparkles,
  X,
  Network,
  List,
  Link2,
  Plus,
} from 'lucide-react'
import type { AskRequest, AskResponse, Note, Workspace } from '../shared/model'
import { headings } from '../shared/links'
import { related } from '../shared/search'
import { errorText, request } from './api'
import { copyText, IconButton, pathTo } from './ui'
import { CliSummary, sendNotice } from './Dialogs'
import { filterNotes } from './Library'
import { useModelSelection } from './ModelPicker'

function revealFeedback(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' })
}

interface Props {
  note: Note
  notes: Note[]
  ai: Workspace['ai']
  edges: [string, string][]
  go: (route: string) => void
  close: () => void
  settings: () => void
  jump: (i: number) => void
  flush: () => Promise<boolean>
  notify: (text: string) => void
  justSaved: (note: Note) => Note
}

export function Assistant({
  note,
  notes,
  ai,
  edges,
  go,
  close,
  settings,
  jump,
  flush,
  notify,
  justSaved,
}: Props) {
  const [info, setInfo] = useState(false)
  const [question, setQuestion] = useState('')
  const [ids, setIds] = useState([note.id])
  const [search, setSearch] = useState('')
  const [picking, setPicking] = useState(false)
  const [searched, setSearched] = useState(false)
  const [result, setResult] = useState<AskResponse>()
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const selection = useModelSelection()
  const selected = ids.map((id) => notes.find((n) => n.id === id)).filter((n): n is Note => !!n)
  const suggested = useMemo(
    () => (searched ? related(question, notes) : []),
    [question, notes, searched],
  )
  const toggle = (id: string) => {
    if (ids.includes(id)) setIds(ids.filter((i) => i !== id))
    else if (ids.length < 8) setIds([...ids, id])
    else setError('문서는 8개까지 선택할 수 있습니다.')
    setResult(undefined)
  }
  const input = (s: string) => {
    setError('')
    setQuestion(s)
    setResult(undefined)
    setSearched(false)
  }
  async function send() {
    if (!question.trim() || sending) return
    setError('')
    setResult(undefined)
    if (!searched) {
      setSearched(true)
      setPicking(false)
      return
    }
    if (!ai.configured || !selected.length) return
    try {
      setSending(true)
      if (!(await flush())) return
      setResult(
        await request<AskResponse>('ask', {
          question,
          ids: selected.map((n) => n.id),
          versions: selected.map((n) => justSaved(n).version),
          selection,
        } satisfies AskRequest),
      )
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSending(false)
    }
  }
  async function copy() {
    try {
      const context = selected.map((n, i) => '[' + (i + 1) + '] ' + n.title + '\n' + n.body).join('\n\n')
      await copyText(question.trim() + '\n\n' + context)
      notify('질문과 선택한 문서를 복사했습니다.')
    } catch (err) {
      setError(errorText(err))
    }
  }
  const toc = info ? headings(note.body) : []
  const back = new Set(edges.filter(([, b]) => b === note.id).map(([a]) => a))
  const forward = new Set(edges.filter(([a]) => a === note.id).map(([, b]) => b))
  const incoming = info ? notes.filter((n) => back.has(n.id)) : []
  const outgoing = info ? notes.filter((n) => forward.has(n.id)) : []
  return (
    <aside className="assistant" aria-label="문서 도구">
      <div className="tools-tabs">
        <button className={!info ? 'active' : ''} onClick={() => setInfo(false)}>
          <Sparkles />
          AI 질문
        </button>
        <button className={info ? 'active' : ''} onClick={() => setInfo(true)}>
          <ListTree />
          문서 정보
        </button>
        <IconButton label="문서 도구 닫기" onClick={close}>
          <X />
        </IconButton>
      </div>
      {info ? (
        <div className="tool-scroll info">
          <h3>
            <List />
            목차
          </h3>
          {toc.length ? (
            toc.map((t, i) => (
              <button
                key={i}
                className="tool-row"
                style={{ paddingLeft: t.level === 3 ? 24 : 8 }}
                onClick={() => jump(i)}
              >
                {t.text}
              </button>
            ))
          ) : (
            <p>문서에 소제목이 없습니다.</p>
          )}
          {(
            [
              ['백링크', incoming],
              ['연결한 문서', outgoing],
            ] as const
          ).map(([title, list]) => (
            <div key={title}>
              <h3>
                <Link2 />
                {title} <span>{list.length}</span>
              </h3>
              {list.length ? (
                list.map((n) => (
                  <button className="tool-row" key={n.id} onClick={() => go(pathTo(n.id))}>
                    <FileText />
                    {n.title}
                  </button>
                ))
              ) : (
                <p>연결이 없습니다.</p>
              )}
            </div>
          ))}
          <button className="outline" onClick={() => go('graph')}>
            <Network />
            그래프 뷰 열기
          </button>
        </div>
      ) : (
        <>
          <div className="tool-scroll">
            <div className="between">
              <h3>
                참고 문서 <span>{selected.length}</span>
              </h3>
              <button disabled={sending} className="add-ref" onClick={() => setPicking(!picking)}>
                {picking ? (
                  '완료'
                ) : (
                  <>
                    <Plus />
                    추가
                  </>
                )}
              </button>
            </div>
            {selected.map((n) => (
              <div key={n.id} className="source">
                <FileText />
                <span title={n.folder + '/' + n.title}>{n.title}</span>
                <IconButton disabled={sending} label={n.title + ' 제외'} onClick={() => toggle(n.id)}>
                  <X />
                </IconButton>
              </div>
            ))}
            {!selected.length && <p>답변에 참고할 문서를 선택하세요.</p>}
            {picking && (
              <div className="pick">
                <label className="search">
                  <Search />
                  <input
                    autoFocus
                    aria-label="참고 문서 검색"
                    placeholder="문서 검색"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                {filterNotes(notes, search)
                  .slice(0, 40)
                  .map((n) => (
                    <button
                      key={n.id}
                      disabled={sending}
                      className="tool-row"
                      onClick={() => toggle(n.id)}
                    >
                      {ids.includes(n.id) ? <Check /> : <Plus />}
                      <span>
                        {n.folder ? n.folder + ' / ' : ''}
                        {n.title}
                      </span>
                    </button>
                  ))}
              </div>
            )}
            {!picking && !searched && (
              <div className="starter">
                <div className="spark">
                  <Sparkles />
                </div>
                <h2>문서에 질문해 보세요</h2>
                <p>
                  관련 문서를 먼저 찾고, 답변에 참고할
                  <br />
                  문서를 직접 선택하세요.
                </p>
                {[
                  '이 문서의 핵심을 요약해 줘',
                  '관련 문서에서 공통점을 찾아줘',
                  '다음에 할 일을 정리해 줘',
                ].map((s, i) => (
                  <button
                    key={s}
                    className="prompt"
                    onClick={() => {
                      input(s)
                      setSearched(true)
                    }}
                  >
                    {i === 0 ? <List /> : i === 1 ? <Link2 /> : <MessageSquareText />}
                    <span>{s}</span>
                    <ArrowUpRight />
                  </button>
                ))}
              </div>
            )}
            {searched && !result && !picking && (
              <div className="results">
                <h3>관련 문서</h3>
                {suggested.length ? (
                  suggested.map(({ note: n, excerpt }) => (
                    <button
                      key={n.id}
                      disabled={sending}
                      className="candidate"
                      onClick={() => toggle(n.id)}
                    >
                      {ids.includes(n.id) ? <Check /> : <CirclePlus />}
                      <span>
                        {n.title}
                        <small>
                          {n.folder && n.folder + ' · '}
                          {excerpt}
                        </small>
                      </span>
                    </button>
                  ))
                ) : (
                  <p>검색어와 일치하는 다른 자료가 없어요. 참고 문서를 직접 추가할 수 있습니다.</p>
                )}
              </div>
            )}
            {result && (
              <div ref={revealFeedback} className="answer" aria-live="polite">
                <h3>답변</h3>
                <p>{result.answer}</p>
                <h3>참고한 문서</h3>
                {result.sources.map((id, i) => (
                  <button key={id} className="tool-row" onClick={() => go(pathTo(id))}>
                    [{i + 1}] {notes.find((n) => n.id === id)?.title}
                  </button>
                ))}
              </div>
            )}
            {error && (
              <p ref={revealFeedback} role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="composer">
            <button className="model" onClick={settings} aria-haspopup="dialog" title="Codex CLI 설정">
              <CliSummary ai={ai} selection={selection} />
              <ArrowUpRight />
            </button>
            {searched && (
              <p id="ask-notice">
                {ai.configured ? (
                  sendNotice
                ) : (
                  <>
                    질문과 선택한 문서를 복사할 수 있습니다.{' '}
                    <button className="link" onClick={settings}>
                      설정 방법
                    </button>
                  </>
                )}
              </p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void send()
              }}
            >
              <textarea
                aria-label="문서에 질문"
                aria-describedby={searched ? 'ask-notice' : undefined}
                placeholder="무엇이 궁금한가요?"
                rows={3}
                maxLength={2000}
                value={question}
                disabled={sending}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    // Enter in the editor only searches. Sending requires the separate submit button.
                    if (!e.repeat && !searched) void send()
                  }
                }}
                onChange={(e) => input(e.target.value)}
              />
              <div className="between">
                <IconButton label="질문과 문서 복사" disabled={!selected.length} onClick={copy}>
                  <Copy />
                </IconButton>
                {searched && !ai.configured ? (
                  <button type="button" disabled={!selected.length} className="primary" onClick={copy}>
                    자료 복사
                  </button>
                ) : (
                  <button
                    type="submit"
                    aria-describedby={searched ? 'ask-notice' : undefined}
                    disabled={sending || !question.trim() || (searched && !selected.length)}
                    className="primary"
                  >
                    {sending ? '답변 생성 중' : searched ? 'AI에게 보내기' : '관련 문서 찾기'}
                    {searched ? <ArrowUp /> : <Search />}
                  </button>
                )}
              </div>
            </form>
          </div>
        </>
      )}
    </aside>
  )
}
