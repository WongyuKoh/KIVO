import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize, Minus, Plus, Search, Settings, X } from 'lucide-react'
import type { Note } from '../shared/model'
import { IconButton } from './ui'
import { filterNotes } from './Library'
import { GraphCanvas, type GraphControls } from './GraphCanvas'
import './Graph.css'

const defaults = { orphans: true, colors: false, size: 100, width: 100, distance: 110 }
const sliders = [
  ['size', '노드 크기', 50, 200, '%'],
  ['width', '선 두께', 50, 300, '%'],
  ['distance', '연결 거리', 50, 250, ''],
] as const

function graphData(notes: Note[], edges: [string, string][], term: string, orphans: boolean) {
  const matches = new Set(filterNotes(notes, term).map((n) => n.id))
  const neighbors = new Map(notes.map((n) => [n.id, new Set<string>()]))
  const folders = new Map<string, number>()
  for (const note of notes) {
    if (!folders.has(note.folder)) folders.set(note.folder, folders.size)
  }
  for (const [a, b] of edges) {
    neighbors.get(a)?.add(b)
    neighbors.get(b)?.add(a)
  }
  const visible = new Set(matches)
  for (const id of matches) {
    for (const neighbor of neighbors.get(id)!) visible.add(neighbor)
  }
  const nodes = notes
    .filter((n) => visible.has(n.id) && (orphans || neighbors.get(n.id)!.size))
    .map((note) => {
      const chars = Array.from(note.title)
      const label = chars.length > 16 ? chars.slice(0, 15).join('') + '…' : note.title
      return {
        note,
        label,
        labelWidth: label.replace(/[^\x00-\x7F]/g, 'xx').length * 7,
        neighbors: neighbors.get(note.id)!,
        group: folders.get(note.folder)!,
        match: Boolean(term) && matches.has(note.id),
      }
    })
    .sort((a, b) => Number(b.match) - Number(a.match) || b.neighbors.size - a.neighbors.size)
  const indices = new Map(nodes.map(({ note }, i) => [note.id, i]))
  const links: [number, number][] = []
  // 서로 참조하는 문서도 같은 두 점 사이에는 선을 하나만 그린다.
  nodes.forEach(({ neighbors }, source) => {
    for (const id of neighbors) {
      const target = indices.get(id)
      if (target !== undefined && source < target) links.push([source, target])
    }
  })
  return { nodes, links }
}

export type GraphData = ReturnType<typeof graphData>
export type GraphSettings = typeof defaults

export function Graph({
  notes,
  edges,
  go,
}: {
  notes: Note[]
  edges: [string, string][]
  go: (r: string) => void
}) {
  const [term, setTerm] = useState('')
  const [settings, setSettings] = useState(defaults)
  const [open, setOpen] = useState(false)
  const query = useRef<HTMLInputElement>(null)
  const config = useRef<HTMLButtonElement>(null)
  const controls = useRef<GraphControls>(null)
  const search = useDeferredValue(term.trim())
  const data = useMemo(
    () => graphData(notes, edges, search, settings.orphans),
    [notes, edges, search, settings.orphans],
  )
  function clearSearch() {
    setTerm('')
    query.current?.focus()
  }
  useEffect(() => {
    if (!open) return
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        config.current?.focus()
      }
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])

  return (
    <section className="graph" aria-label="그래프 뷰">
      <div className="graph-bar">
        <div className="search">
          <Search />
          <input
            ref={query}
            aria-label="그래프 검색"
            placeholder="문서와 연결 찾기"
            value={term}
            onFocus={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') clearSearch()
            }}
            onChange={(e) => setTerm(e.target.value)}
          />
          {term && (
            <IconButton label="검색어 지우기" onClick={clearSearch}>
              <X />
            </IconButton>
          )}
        </div>
        <button
          className="icon"
          ref={config}
          aria-label="그래프 설정"
          title="그래프 설정"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Settings />
        </button>
      </div>
      {open && (
        <div className="graph-options">
          <div className="between">
            <h3>그래프 설정</h3>
            <button className="link" onClick={() => setSettings(defaults)}>
              기본값 복원
            </button>
          </div>
          <label>
            연결 없는 문서 표시
            <input
              type="checkbox"
              checked={settings.orphans}
              onChange={(e) => setSettings({ ...settings, orphans: e.target.checked })}
            />
          </label>
          <label>
            폴더별 색상
            <input
              type="checkbox"
              checked={settings.colors}
              onChange={(e) => setSettings({ ...settings, colors: e.target.checked })}
            />
          </label>
          {sliders.map(([key, label, min, max, unit]) => (
            <label key={key}>
              {label}
              <input
                type="range"
                min={min}
                max={max}
                step={5}
                value={settings[key]}
                aria-label={label}
                aria-valuetext={settings[key] + unit}
                onChange={(e) => setSettings({ ...settings, [key]: e.target.valueAsNumber })}
              />
              <span>
                {settings[key]}
                {unit}
              </span>
            </label>
          ))}
        </div>
      )}
      <div className="graph-canvas" onPointerDown={() => setOpen(false)} onFocus={() => setOpen(false)}>
        {data.nodes.length ? (
          <GraphCanvas ref={controls} data={data} settings={settings} go={go} />
        ) : (
          <div className="graph-empty">
            {!notes.length ? (
              <p>문서를 만들면 여기에 연결이 표시됩니다.</p>
            ) : (
              <>
                <p>{search ? '검색 조건에 맞는 문서가 없습니다.' : '서로 연결된 문서가 없습니다.'}</p>
                <button
                  className="link"
                  onClick={() => {
                    setSettings({ ...settings, orphans: true })
                    clearSearch()
                  }}
                >
                  모든 문서 표시
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="graph-footer">
        <span role="status">
          문서 {data.nodes.length}개 · 연결 {data.links.length}개
        </span>
        {!!data.nodes.length && (
          <div className="actions">
            <IconButton label="축소" onClick={() => controls.current?.zoom(0.8)}>
              <Minus />
            </IconButton>
            <IconButton label="확대" onClick={() => controls.current?.zoom(1.25)}>
              <Plus />
            </IconButton>
            <IconButton label="전체 맞춤" onClick={() => controls.current?.fit()}>
              <Maximize />
            </IconButton>
          </div>
        )}
      </div>
    </section>
  )
}
