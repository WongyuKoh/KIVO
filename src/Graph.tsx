import { useState } from 'react'
import { Search } from 'lucide-react'
import type { Note } from '../shared/model'
import { pathTo } from './ui'
import { filterNotes } from './Library'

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
  const [hover, setHover] = useState('')
  const matches = filterNotes(notes, term)
  const selected = new Set(matches.slice(0, 50).map((n) => n.id))
  const counts = new Map<string, number>()
  const neighbors = new Set(selected)
  for (const [a, b] of edges) {
    counts.set(a, (counts.get(a) ?? 0) + 1)
    counts.set(b, (counts.get(b) ?? 0) + 1)
    if (selected.has(a)) neighbors.add(b)
    if (selected.has(b)) neighbors.add(a)
  }
  const degree = (id: string) => counts.get(id) ?? 0
  const nodes = notes
    .filter((n) => neighbors.has(n.id))
    .sort(
      (a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)) || degree(b.id) - degree(a.id),
    )
    .slice(0, 50)
  const folders = [...new Set(nodes.map((n) => n.folder))]
  const cols = Math.max(3, Math.ceil(Math.sqrt(nodes.length)))
  const rows = Math.max(3, Math.ceil(nodes.length / cols))
  const coords = new Map(
    nodes.map((n, i) => {
      const ring = Math.floor((i - 1) / 8) + 1
      const a = ((i - 1) * Math.PI * 2) / Math.max(1, Math.min(8, nodes.length - 1)) - Math.PI / 2
      return [
        n.id,
        nodes.length <= 9
          ? { x: 300 + ring * 198 * Math.cos(a), y: 205 + ring * 148 * Math.sin(a) }
          : { x: 100 + (i % cols) * 200, y: 65 + Math.floor(i / cols) * 135 + ((i % cols) % 2) * 27 },
      ]
    }),
  )
  return (
    <section className="listing graph">
      <div className="between">
        <h1>그래프 뷰</h1>
        <label className="search">
          <Search />
          <input
            aria-label="그래프 검색"
            placeholder="문서와 연결 찾기"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </label>
      </div>
      <p>
        {nodes.length}개 문서 · {edges.filter(([a, b]) => coords.has(a) && coords.has(b)).length}개 연결
        {notes.length > 50 ? ' · 최대 50개 표시' : ''}
      </p>
      <div className="graph-canvas">
        {nodes.length ? (
          <svg
            aria-label="문서 연결 그래프"
            viewBox={'0 0 ' + cols * 200 + ' ' + rows * 135}
            style={{ minWidth: cols * 160 }}
          >
            {edges.map(([a, b]) => {
              const u = coords.get(a),
                v = coords.get(b)
              return (
                u &&
                v && (
                  <line
                    key={a + '-' + b}
                    x1={u.x}
                    y1={u.y}
                    x2={v.x}
                    y2={v.y}
                    stroke={hover === a || hover === b ? '#4364e8' : '#d0d7e5'}
                    strokeWidth="1.6"
                  />
                )
              )
            })}
            {nodes.map((n) => {
              const c = coords.get(n.id)!
              const color = ['#315fe9', '#0c9e88', '#945de5', '#ed9845', '#478ca9'][
                folders.indexOf(n.folder) % 5
              ]
              return (
                <g
                  role="button"
                  tabIndex={0}
                  key={n.id}
                  transform={'translate(' + c.x + ',' + c.y + ')'}
                  onFocus={() => setHover(n.id)}
                  onBlur={() => setHover('')}
                  onMouseEnter={() => setHover(n.id)}
                  onMouseLeave={() => setHover('')}
                  onClick={() => go(pathTo(n.id))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') go(pathTo(n.id))
                  }}
                >
                  <title>{n.title}</title>
                  <rect x="-54" y="-22" width="108" height="72" rx="6" fill="transparent" />
                  <circle
                    r={Math.min(22, 10 + degree(n.id) * 2)}
                    fill={color}
                    stroke="white"
                    strokeWidth="4"
                  />
                  <text
                    textAnchor="middle"
                    y="41"
                    fill="#26334b"
                    stroke="white"
                    strokeWidth="6"
                    paintOrder="stroke"
                  >
                    {n.title.length > 13 ? n.title.slice(0, 12) + '…' : n.title}
                  </text>
                </g>
              )
            })}
          </svg>
        ) : (
          <p className="empty">표시할 문서가 없습니다.</p>
        )}
      </div>
      <div className="legend">
        {folders.map((f, i) => (
          <span key={f}>
            <i style={{ background: ['#315fe9', '#0c9e88', '#945de5', '#ed9845', '#478ca9'][i % 5] }} />
            {f || '내 문서'}
          </span>
        ))}
      </div>
    </section>
  )
}
