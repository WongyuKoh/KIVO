import {
  memo,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type Ref,
} from 'react'
import { fullName } from '../shared/links'
import { pathTo } from './ui'
import type { GraphData, GraphSettings } from './Graph'
import type { LayoutCommand, Point } from './graph.worker'

const palette = ['#577bb2', '#39847d', '#8c6bb1', '#b47750', '#927446', '#b06284']

type View = Point & { scale: number }
export interface GraphControls {
  fit: () => void
  zoom: (factor: number) => void
}

function fitView(svg: SVGSVGElement, points: Point[]): View {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    right = Math.max(right, p.x)
    top = Math.min(top, p.y)
    bottom = Math.max(bottom, p.y)
  }
  const { clientWidth: w, clientHeight: h } = svg
  const scale = Math.min(
    2.2,
    Math.max(w - 220, w * 0.6) / Math.max(1, right - left),
    Math.max(h - 205, h * 0.42) / Math.max(1, bottom - top),
  )
  return { scale, x: (w - (left + right) * scale) / 2, y: (h - (top + bottom) * scale) / 2 }
}

function zoomAt(view: View, factor: number, origin: Point, dest = origin): View {
  const scale = Math.max(0.005, Math.min(12, view.scale * factor))
  return {
    scale,
    x: dest.x - ((origin.x - view.x) * scale) / view.scale,
    y: dest.y - ((origin.y - view.y) * scale) / view.scale,
  }
}

function localPoint(svg: SVGSVGElement, event: { clientX: number; clientY: number }) {
  const rect = svg.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function midpoint(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}
function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

// 글자 크기는 화면 기준으로 유지하고, 겹치는 제목은 확대하거나 초점을 옮기면 드러낸다.
function labelGrid() {
  const cells = new Set<number>()
  return (x: number, y: number, halfWidth: number, height: number, force = false) => {
    const keys: number[] = []
    for (let i = Math.floor((x - halfWidth) / 8); i <= (x + halfWidth) / 8; i++) {
      for (let j = Math.floor((y - height) / 8); j <= (y + height) / 8; j++) {
        const key = i * 65536 + j
        if (!force && cells.has(key)) return false
        keys.push(key)
      }
    }
    keys.forEach((key) => cells.add(key))
    return true
  }
}

export const GraphCanvas = memo(function GraphCanvas({
  ref,
  data,
  settings,
  go,
}: {
  ref: Ref<GraphControls>
  data: GraphData
  settings: GraphSettings
  go: (route: string) => void
}) {
  const open = (id: string) => go(pathTo(id))
  const canvas = useRef<SVGSVGElement>(null)
  const worker = useRef<Worker | null>(null)
  const [canvasWidth, setCanvasWidth] = useState(0)
  const [points, setPoints] = useState<Point[]>([])
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 })
  const [hover, setHover] = useState<number>()
  const [focus, setFocus] = useState<number>()
  const pointers = useRef(new Map<number, Point>()).current
  const drag = useRef<{ node?: number; position?: Point; moved: boolean }>({ moved: false })
  const send = (command: LayoutCommand) => worker.current?.postMessage(command)

  useLayoutEffect(() => {
    const svg = canvas.current!
    worker.current = new Worker(new URL('./graph.worker.ts', import.meta.url), { type: 'module' })
    let latest: Point[] = []
    setCanvasWidth(svg.clientWidth)
    setPoints([])
    setFocus(undefined)
    setHover(undefined)
    pointers.clear()
    drag.current = { moved: false }
    worker.current.onmessage = ({ data: positions }: MessageEvent<Point[]>) => {
      if (!latest.length) setView(fitView(svg, positions))
      latest = positions
      const { node, position } = drag.current
      setPoints(node !== undefined && position ? positions.with(node, position) : positions)
    }
    send({
      type: 'layout',
      count: data.nodes.length,
      edges: data.links,
      distance: settings.distance,
      aspect: svg.clientWidth / svg.clientHeight,
      animate: data.nodes.length < 500 && !matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
    const observer = new ResizeObserver(() => {
      setCanvasWidth(svg.clientWidth)
      if (latest.length) setView(fitView(svg, latest))
    })
    observer.observe(svg)
    return () => {
      worker.current?.terminate()
      observer.disconnect()
    }
  }, [data])

  useLayoutEffect(() => {
    const timer = setTimeout(
      () => send({ type: 'distance', distance: settings.distance }),
      data.nodes.length < 500 ? 0 : 120,
    )
    return () => clearTimeout(timer)
  }, [data, settings.distance])

  function fit() {
    if (points.length) setView(fitView(canvas.current!, points))
  }
  function zoom(factor: number) {
    const svg = canvas.current!
    setView((v) => zoomAt(v, factor, { x: svg.clientWidth / 2, y: svg.clientHeight / 2 }))
  }
  useImperativeHandle(ref, () => ({ fit, zoom }))

  useLayoutEffect(() => {
    const svg = canvas.current!
    function wheel(event: WheelEvent) {
      event.preventDefault()
      const delta = event.deltaY * (event.deltaMode ? 16 : 1)
      const origin = localPoint(svg, event)
      setView((v) => zoomAt(v, Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)), origin))
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [])

  function finishDrag() {
    const { node, position } = drag.current
    if (node !== undefined && position) send({ type: 'move', index: node, position })
    drag.current = { moved: true }
    setHover(undefined)
  }

  function down(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !points.length) return
    event.preventDefault()
    const svg = event.currentTarget
    svg.focus({ preventScroll: true })
    svg.setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, localPoint(svg, event))
    // 한 손가락으로 옮긴 위치를 확정한 뒤 두 손가락 확대를 시작한다.
    if (pointers.size > 1) return finishDrag()
    const id = (event.target as Element).closest('g')?.dataset.index
    drag.current = { node: id ? Number(id) : undefined, moved: false }
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    const previous = pointers.get(event.pointerId)
    if (!previous) return
    const next = localPoint(event.currentTarget, event)
    if (!drag.current.moved && distance(previous, next) < 5) return
    drag.current.moved = true
    pointers.set(event.pointerId, next)
    const { node } = drag.current
    if (pointers.size === 2) {
      const other = [...pointers.values()].find((point) => point !== next)!
      const factor = distance(other, next) / Math.max(1, distance(other, previous))
      setView((v) => zoomAt(v, factor, midpoint(previous, other), midpoint(next, other)))
    } else if (pointers.size === 1 && node === undefined) {
      setView((v) => ({ ...v, x: v.x + next.x - previous.x, y: v.y + next.y - previous.y }))
    } else if (node !== undefined) {
      setHover(node)
      const from = drag.current.position ?? points[node]
      const position = {
        x: from.x + (next.x - previous.x) / view.scale,
        y: from.y + (next.y - previous.y) / view.scale,
      }
      drag.current.position = position
      setPoints((prev) => prev.with(node, position))
    }
  }

  function release(event: PointerEvent<SVGSVGElement>) {
    if (!pointers.delete(event.pointerId)) return
    const { node, moved } = drag.current
    if (node === undefined) return
    if (moved) finishDrag()
    else if (event.type === 'pointerup') open(data.nodes[node].note.id)
  }

  const active = hover ?? focus
  const selected = active === undefined ? undefined : data.nodes[active]
  const projected =
    points.length !== data.nodes.length
      ? []
      : points.map((p, i) => {
          const degree = data.nodes[i].neighbors.size
          const r =
            (4 + Math.min(8, Math.sqrt(degree) * 2)) *
            (settings.size / 100) *
            Math.max(0.35, Math.min(1.35, Math.sqrt(view.scale)))
          return { x: p.x * view.scale + view.x, y: p.y * view.scale + view.y, r }
        })
  // 같은 색의 선은 경로 하나로 묶어 확대·이동할 때 변경되는 DOM 수를 줄인다.
  let lines = '',
    highlighted = ''
  if (projected.length) {
    for (const [a, b] of data.links) {
      const u = projected[a],
        v = projected[b]
      const line = 'M' + u.x + ',' + u.y + 'L' + v.x + ',' + v.y
      if (a === active || b === active) highlighted += line
      else lines += line
    }
  }
  const reserve = labelGrid()
  for (const { x, y, r } of projected) reserve(x, y, r, r, true)
  const labels = new Map<number, number>()
  function placeLabel(i: number) {
    const { x, y, r } = projected[i]
    const half = data.nodes[i].labelWidth / 2
    const center = Math.max(half + 6, Math.min(canvasWidth - half - 6, x))
    if (x >= 0 && x <= canvasWidth && reserve(center, y + r + 16, half, 7, i === active))
      labels.set(i, center - x)
  }
  // 선택한 문서와 직접 연결된 문서의 제목을 먼저 배치한다.
  if (active !== undefined && projected[active]) placeLabel(active)
  if (selected && projected.length) {
    projected.forEach((_, i) => {
      if (selected.neighbors.has(data.nodes[i].note.id)) placeLabel(i)
    })
  }
  projected.forEach((_, i) => {
    if (!labels.has(i)) placeLabel(i)
  })

  return (
    <>
      <svg
        ref={canvas}
        aria-label="문서 연결 그래프"
        tabIndex={0}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return
          const step = e.shiftKey ? 100 : 40
          if (e.key === '+' || e.key === '=') zoom(1.25)
          else if (e.key === '-') zoom(0.8)
          else if (e.key === '0') fit()
          else if (e.key === 'ArrowUp') setView({ ...view, y: view.y - step })
          else if (e.key === 'ArrowDown') setView({ ...view, y: view.y + step })
          else if (e.key === 'ArrowLeft') setView({ ...view, x: view.x - step })
          else if (e.key === 'ArrowRight') setView({ ...view, x: view.x + step })
          else return
          e.preventDefault()
        }}
      >
        <path
          d={lines}
          stroke="#c9cfd9"
          opacity={selected ? 0.24 : 1}
          strokeWidth={settings.width / 100}
        />
        <path
          d={highlighted}
          stroke="var(--blue)"
          opacity={0.7}
          strokeWidth={settings.width / 100 + 0.5}
        />
        {projected.map(({ x, y, r }, i) => {
          const { note, match, group, label } = data.nodes[i]
          const neighbor = selected?.neighbors.has(note.id)
          const state =
            active === i ? 'active' : neighbor ? 'neighbor' : selected ? 'muted' : match ? 'match' : ''
          const fill =
            state === 'active' || state === 'match'
              ? 'var(--blue)'
              : neighbor
                ? '#5774bf'
                : settings.colors
                  ? palette[group % palette.length]
                  : '#808999'
          const hitRadius = Math.max(6, Math.min(18, 30 * view.scale))
          return (
            <g
              key={note.id}
              role="button"
              tabIndex={0}
              aria-label={note.title}
              data-index={i}
              transform={'translate(' + x + ',' + y + ')'}
              className={state && 'graph-' + state}
              onPointerEnter={(e) => {
                if (e.pointerType !== 'touch' && !pointers.size) setHover(i)
              }}
              onPointerLeave={() => setHover(undefined)}
              onFocus={(e) => {
                setFocus(i)
                setHover(undefined)
                const svg = e.currentTarget.ownerSVGElement!
                const w = svg.clientWidth,
                  h = svg.clientHeight
                if (x < 20 || x > w - 20 || y < 60 || y > h - 75)
                  setView({ ...view, x: view.x + w / 2 - x, y: view.y + h / 2 - y })
              }}
              onBlur={() => setFocus(undefined)}
              onClick={(e) => {
                if (e.detail === 0) open(note.id)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  open(note.id)
                }
              }}
            >
              <title>{fullName(note)}</title>
              <circle
                r={r}
                fill={fill}
                stroke="transparent"
                strokeWidth={Math.max(0, (hitRadius - r) * 2)}
              />
              {labels.has(i) && (
                <text x={labels.get(i)} y={r + 20}>
                  {label}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {!points.length && (
        <div className="graph-empty" role="status">
          연결을 배치하고 있습니다…
        </div>
      )}
    </>
  )
})
