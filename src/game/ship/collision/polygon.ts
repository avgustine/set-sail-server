import type { CircleObstacle, Point } from './geometry.ts'

const EPSILON = 1e-8

function nearestOnSegment(point: Point, start: Point, end: Point): Point {
  const dx = end.x - start.x
  const dz = end.z - start.z
  const lengthSquared = dx * dx + dz * dz
  const fraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
    ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared,
  ))
  return { x: start.x + dx * fraction, z: start.z + dz * fraction }
}

export function pointInPolygon(point: Point, vertices: readonly Point[]): boolean {
  let inside = false
  for (let index = 0, previous = vertices.length - 1; index < vertices.length; previous = index++) {
    const first = vertices[previous]!
    const second = vertices[index]!
    if ((first.z > point.z) !== (second.z > point.z) &&
        point.x < (second.x - first.x) * (point.z - first.z) / (second.z - first.z) + first.x) {
      inside = !inside
    }
  }
  return inside
}

export function pointTouchesPolygon(point: Point, obstacle: CircleObstacle, clearance = 0): boolean {
  const vertices = obstacle.points!
  const local = { x: point.x - obstacle.x, z: point.z - obstacle.z }
  if (Math.hypot(local.x, local.z) > obstacle.radius + clearance + EPSILON) return false
  if (pointInPolygon(local, vertices)) return true
  return vertices.some((start, index) => {
    const nearest = nearestOnSegment(local, start, vertices[(index + 1) % vertices.length]!)
    const distance = Math.hypot(local.x - nearest.x, local.z - nearest.z)
    return clearance > 0 ? distance < clearance - EPSILON : distance <= EPSILON
  })
}

export function sweepPolygon(
  start: Point, dx: number, dz: number, obstacle: CircleObstacle, clearance: number,
): { time: number, normal: Point } | undefined {
  const vertices = obstacle.points!
  const local = { x: start.x - obstacle.x, z: start.z - obstacle.z }
  if (pointInPolygon(local, vertices)) return { time: 0, normal: { x: 0, z: 0 } }
  let signedArea = 0
  for (let index = 0; index < vertices.length; index++) {
    const first = vertices[index]!
    const second = vertices[(index + 1) % vertices.length]!
    signedArea += first.x * second.z - second.x * first.z
  }
  const orientation = Math.sign(signedArea) || 1
  let nearest: { time: number, normal: Point } | undefined
  const consider = (time: number, normal: Point) => {
    if (time >= -EPSILON && time <= 1 + EPSILON && (!nearest || time < nearest.time)) {
      nearest = { time: Math.max(0, time), normal }
    }
  }

  for (let index = 0; index < vertices.length; index++) {
    const first = vertices[index]!
    const second = vertices[(index + 1) % vertices.length]!
    const edgeX = second.x - first.x
    const edgeZ = second.z - first.z
    const length = Math.hypot(edgeX, edgeZ)
    if (length <= EPSILON) continue
    const inward = { x: -edgeZ / length * orientation, z: edgeX / length * orientation }
    const distance = (local.x - first.x) * inward.x + (local.z - first.z) * inward.z
    const velocity = dx * inward.x + dz * inward.z
    if (velocity > EPSILON && distance <= clearance + EPSILON) {
      const time = Math.max(0, (-clearance - distance) / velocity)
      const along = ((local.x + dx * time - first.x) * edgeX +
        (local.z + dz * time - first.z) * edgeZ) / (length * length)
      if (distance <= -clearance + EPSILON || Math.abs(distance) <= clearance + EPSILON) {
        if (along >= 0 && along <= 1) consider(time, inward)
      }
    }

    if (clearance <= 0) continue
    const differenceX = local.x - first.x
    const differenceZ = local.z - first.z
    const speedSquared = dx * dx + dz * dz
    if (speedSquared <= EPSILON) continue
    const dot = differenceX * dx + differenceZ * dz
    if (dot >= 0) continue
    const remaining = differenceX * differenceX + differenceZ * differenceZ - clearance * clearance
    const discriminant = dot * dot - speedSquared * remaining
    if (discriminant < 0) continue
    const time = remaining <= 0 ? 0 : (-dot - Math.sqrt(discriminant)) / speedSquared
    const hitX = differenceX + dx * time
    const hitZ = differenceZ + dz * time
    const hitDistance = Math.hypot(hitX, hitZ)
    if (hitDistance > EPSILON) consider(time, { x: -hitX / hitDistance, z: -hitZ / hitDistance })
  }
  return nearest
}