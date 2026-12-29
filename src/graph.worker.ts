import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationNodeDatum,
  type SimulationLinkDatum,
} from 'd3-force'

export type Point = { x: number; y: number }
export type LayoutCommand =
  | {
      type: 'layout'
      count: number
      edges: [number, number][]
      distance: number
      aspect: number
      animate: boolean
    }
  | { type: 'distance'; distance: number }
  | { type: 'move'; index: number; position: Point }

let animate = false
let distance: number
const links = forceLink<SimulationNodeDatum, SimulationLinkDatum<SimulationNodeDatum>>()
const simulation = forceSimulation()
  .stop()
  .alphaDecay(0.075)
  .alphaMin(0.01)
  .force('link', links)
  .force('charge', forceManyBody().strength(-520))
  .force('collision', forceCollide(34))
  .on('tick', draw)

function draw() {
  postMessage(simulation.nodes().map(({ x, y }) => ({ x, y })))
}

self.onmessage = ({ data }: MessageEvent<LayoutCommand>) => {
  if (data.type === 'layout') {
    animate = data.animate
    distance = data.distance
    const aspect = Math.min(2, Math.max(0.5, data.aspect))
    simulation
      .nodes(Array.from({ length: data.count }, () => ({})))
      .force('x', forceX(0).strength(0.048 / aspect))
      .force('y', forceY(0).strength(0.048 * aspect))
    links.distance(data.distance).links(data.edges.map(([source, target]) => ({ source, target })))
    // 처음에는 배치가 안정된 뒤 표시하고, 이후에는 조작할 때만 주변 문서를 움직인다.
    simulation.tick(80)
  } else {
    if (data.type === 'move') {
      const node = simulation.nodes()[data.index]
      node.x = node.fx = data.position.x
      node.y = node.fy = data.position.y
    } else {
      if (distance === data.distance) return
      distance = data.distance
      links.distance(distance)
    }
    simulation.alpha(data.type === 'move' ? 0.15 : 0.45)
    if (animate) simulation.restart()
    else simulation.stop().tick(30)
  }
  draw()
}
