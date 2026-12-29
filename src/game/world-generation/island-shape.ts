import type { Point } from '../ship/collision/geometry.ts'

const VERTEX_COUNT = 40

export function polygonArea(points: readonly Point[]): number {
  let twiceArea = 0
  for (let index = 0; index < points.length; index++) {
    const point = points[index]!
    const next = points[(index + 1) % points.length]!
    twiceArea += point.x * next.z - next.x * point.z
  }
  return Math.abs(twiceArea) / 2
}

export function createIslandShape(area: number, random: () => number): { radius: number, points: Point[] } {
  const family = Math.floor(random() * 4)
  const firstPhase = random() * Math.PI * 2
  const secondPhase = random() * Math.PI * 2
  const thirdPhase = random() * Math.PI * 2
  const rotation = random() * Math.PI * 2
  const stretch = family === 1 ? 1.35 + random() * 0.3 : family === 2 ? 1.2 + random() * 0.2 : 1
  const bend = family === 2 ? 1.1 + random() * 0.4 : 0
  const bayDepth = family === 3 ? 0.62 + random() * 0.16 : 0
  const cosine = Math.cos(rotation)
  const sine = Math.sin(rotation)
  const points = Array.from({ length: VERTEX_COUNT }, (_, index) => {
    const angle = index * Math.PI * 2 / VERTEX_COUNT
    const bayAngle = Math.atan2(Math.sin(angle - firstPhase), Math.cos(angle - firstPhase))
    const distance = 1 + 0.09 * Math.sin(angle * 2 + firstPhase) +
      0.06 * Math.sin(angle * 3 + secondPhase) + 0.025 * Math.sin(angle * 5 + thirdPhase)
      - bayDepth * Math.exp(-bayAngle * bayAngle / 0.24)
    const originalX = Math.cos(angle) * distance
    const originalZ = Math.sin(angle) * distance
    const x = originalX * stretch
    const z = originalZ / stretch + bend * (originalX * originalX - 0.5)
    return { x: x * cosine - z * sine, z: x * sine + z * cosine }
  })
  const scale = Math.sqrt(area / polygonArea(points))
  for (const point of points) {
    point.x *= scale
    point.z *= scale
  }
  return { radius: Math.max(...points.map((point) => Math.hypot(point.x, point.z))), points }
}