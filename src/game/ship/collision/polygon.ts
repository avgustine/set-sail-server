import type { Box, CircleObstacle, Point } from './geometry.ts'

const EPSILON = 1e-8
type Triangle = readonly [Point, Point, Point]
const triangulations = new WeakMap<CircleObstacle, readonly Triangle[] | null>()

function cross(first: Point, second: Point, third: Point): number {
    return (second.x - first.x) * (third.z - first.z) - (second.z - first.z) * (third.x - first.x)
}

function triangulate(obstacle: CircleObstacle): readonly Triangle[] | undefined {
    const cached = triangulations.get(obstacle)
    if (cached !== undefined) return cached ?? undefined
    const vertices = obstacle.points
    if (!vertices || vertices.length < 3) {
        triangulations.set(obstacle, null)
        return undefined
    }
    let area = 0
    for (let index = 0; index < vertices.length; index++) {
        const current = vertices[index]!
        const next = vertices[(index + 1) % vertices.length]!
        area += current.x * next.z - next.x * current.z
    }
    const orientation = Math.sign(area)
    if (!orientation) {
        triangulations.set(obstacle, null)
        return undefined
    }
    const remaining = vertices.map((_, index) => index)
    const triangles: Triangle[] = []
    function insideTriangle(point: Point, first: Point, second: Point, third: Point): boolean {
        return cross(first, second, point) * orientation > EPSILON &&
            cross(second, third, point) * orientation > EPSILON &&
            cross(third, first, point) * orientation > EPSILON
    }
    while (remaining.length > 3) {
        let clipped = false
        for (let position = 0; position < remaining.length; position++) {
            const previous = remaining[(position + remaining.length - 1) % remaining.length]!
            const current = remaining[position]!
            const next = remaining[(position + 1) % remaining.length]!
            const first = vertices[previous]!
            const second = vertices[current]!
            const third = vertices[next]!
            if (cross(first, second, third) * orientation <= EPSILON) continue
            if (remaining.some((index) => index !== previous && index !== current && index !== next &&
                insideTriangle(vertices[index]!, first, second, third))) continue
            triangles.push([first, second, third])
            remaining.splice(position, 1)
            clipped = true
            break
        }
        if (!clipped) {
            triangulations.set(obstacle, null)
            return undefined
        }
    }
    triangles.push([vertices[remaining[0]!]!, vertices[remaining[1]!]!, vertices[remaining[2]!]!])
    triangulations.set(obstacle, triangles)
    return triangles
}

function boxAxes(box: Box): [Point, Point] {
    const sin = Math.sin(box.angle)
    const cos = Math.cos(box.angle)
    return [{ x: cos, z: -sin }, { x: sin, z: cos }]
}

function dot(first: Point, second: Point): number {
    return first.x * second.x + first.z * second.z
}

function boxRadius(box: Box, axis: Point): number {
    const [width, length] = boxAxes(box)
    return box.halfWidth * Math.abs(dot(width, axis)) + box.halfLength * Math.abs(dot(length, axis))
}

function triangleAxes(triangle: Triangle): Point[] {
    return triangle.map((first, index) => {
        const second = triangle[(index + 1) % triangle.length]!
        const dx = second.x - first.x
        const dz = second.z - first.z
        const length = Math.hypot(dx, dz)
        return { x: -dz / length, z: dx / length }
    })
}

function boxTouchesTriangle(box: Box, triangle: Triangle): boolean {
    const axes = [...boxAxes(box), ...triangleAxes(triangle)]
    return axes.every((axis) => {
        const center = dot(box, axis)
        const extent = boxRadius(box, axis)
        const projections = triangle.map((point) => dot(point, axis))
        return center + extent > Math.min(...projections) + EPSILON &&
            center - extent < Math.max(...projections) - EPSILON
    })
}

export function boxTouchesPolygon(box: Box, obstacle: CircleObstacle): boolean {
    const triangles = triangulate(obstacle)
    if (!triangles) {
        return pointTouchesPolygon(box, obstacle, Math.hypot(box.halfWidth, box.halfLength))
    }
    const localBox = { ...box, x: box.x - obstacle.x, z: box.z - obstacle.z }
    return triangles.some((triangle) => boxTouchesTriangle(localBox, triangle))
}

function sweepBoxTriangle(
    box: Box, dx: number, dz: number, triangle: Triangle,
): { time: number, normal: Point } | undefined {
    const axes = [...boxAxes(box), ...triangleAxes(triangle)]
    let entry = -Infinity
    let exit = Infinity
    let normal: Point | undefined
    let shallowestOverlap = Infinity
    let overlapNormal: Point | undefined
    let overlapsInitially = true
    for (const axis of axes) {
        const center = dot(box, axis)
        const extent = boxRadius(box, axis)
        const projections = triangle.map((point) => dot(point, axis))
        const minimum = Math.min(...projections)
        const maximum = Math.max(...projections)
        const low = center - extent
        const high = center + extent
        const velocity = dx * axis.x + dz * axis.z
        const overlap = Math.min(high, maximum) - Math.max(low, minimum)
        if (overlap <= EPSILON) overlapsInitially = false
        if (overlap < shallowestOverlap) {
            shallowestOverlap = overlap
            const triangleCenter = (minimum + maximum) / 2
            overlapNormal = triangleCenter >= center ? axis : { x: -axis.x, z: -axis.z }
        }
        if (Math.abs(velocity) <= EPSILON) {
            if (high <= minimum + EPSILON || low >= maximum - EPSILON) return undefined
            continue
        }
        const firstTime = (minimum - high) / velocity
        const secondTime = (maximum - low) / velocity
        const axisEntry = Math.min(firstTime, secondTime)
        const axisExit = Math.max(firstTime, secondTime)
        if (axisEntry > entry) {
            entry = axisEntry
            normal = velocity > 0 ? axis : { x: -axis.x, z: -axis.z }
        }
        exit = Math.min(exit, axisExit)
        if (entry > exit + EPSILON) return undefined
    }
    if (overlapsInitially) {
        if (!overlapNormal || dx * overlapNormal.x + dz * overlapNormal.z <= EPSILON) return undefined
        return { time: 0, normal: overlapNormal }
    }
    if (!normal || exit < -EPSILON || entry < -EPSILON || entry > 1 + EPSILON) return undefined
    return { time: Math.max(0, entry), normal }
}

export function sweepBoxPolygon(
    box: Box, dx: number, dz: number, obstacle: CircleObstacle,
): { time: number, normal: Point } | undefined {
    const triangles = triangulate(obstacle)
    if (!triangles) return sweepPolygon(box, dx, dz, obstacle, Math.hypot(box.halfWidth, box.halfLength))
    const localBox = { ...box, x: box.x - obstacle.x, z: box.z - obstacle.z }
    let earliest: { time: number, normal: Point } | undefined
    for (const triangle of triangles) {
        const hit = sweepBoxTriangle(localBox, dx, dz, triangle)
        if (hit && (!earliest || hit.time < earliest.time)) earliest = hit
    }
    return earliest
}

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