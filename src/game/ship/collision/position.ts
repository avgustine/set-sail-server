import {
  axes, chestBox, EPSILON, isShipPositionFree, sameFleet, shipBox,
  type Box, type CircleObstacle, type CollisionShip, type Point,
} from './geometry.ts'

function corners(box: Box): Point[] {
  const [width, length] = axes(box)
  return [-1, 1].flatMap((w) => [-1, 1].map((l) => ({
    x: box.x + w * width.x * box.halfWidth + l * length.x * box.halfLength,
    z: box.z + w * width.z * box.halfWidth + l * length.z * box.halfLength,
  })))
}

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
}

function forbiddenArea(ship: CollisionShip, obstacle: Box): Point[] {
  const offsets = corners(shipBox(ship)).map((corner) => ({ x: corner.x - ship.x, z: corner.z - ship.z }))
  const points = corners(obstacle).flatMap((corner) => offsets.map((offset) => ({
    x: corner.x - offset.x, z: corner.z - offset.z,
  }))).sort((a, b) => a.x - b.x || a.z - b.z)
  function halfHull(input: Point[]): Point[] {
    const result: Point[] = []
    for (const point of input) {
      while (result.length >= 2 && cross(result[result.length - 2]!, result[result.length - 1]!, point) <= EPSILON) {
        result.pop()
      }
      result.push(point)
    }
    result.pop()
    return result
  }
  return [...halfHull(points), ...halfHull([...points].reverse())]
}

function nearestOnSegment(point: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const lengthSquared = dx * dx + dz * dz
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSquared))
  return { x: a.x + dx * t, z: a.z + dz * t }
}

function intersection(a: Point, b: Point, c: Point, d: Point): Point | undefined {
  const ab = { x: b.x - a.x, z: b.z - a.z }
  const cd = { x: d.x - c.x, z: d.z - c.z }
  const denominator = ab.x * cd.z - ab.z * cd.x
  if (Math.abs(denominator) < EPSILON) return undefined
  const difference = { x: c.x - a.x, z: c.z - a.z }
  const t = (difference.x * cd.z - difference.z * cd.x) / denominator
  const u = (difference.x * ab.z - difference.z * ab.x) / denominator
  if (t < -EPSILON || t > 1 + EPSILON || u < -EPSILON || u > 1 + EPSILON) return undefined
  return { x: a.x + t * ab.x, z: a.z + t * ab.z }
}

function findPosition(
  shapes: readonly CollisionShip[], others: readonly CollisionShip[], chestList: readonly Point[],
  worldHalfSize: number, circles: readonly CircleObstacle[], cornerRadiusPercent: number,
): Point | undefined {
  const ship = shapes[0]!
  const isFree = (point: Point) => shapes.every((shape) =>
    isShipPositionFree(
      { x: point.x, z: point.z, angle: shape.angle, scale: shape.scale, fleetId: shape.fleetId },
      others, chestList, worldHalfSize, circles, cornerRadiusPercent,
    ),
  )
  if (isFree(ship)) return { x: ship.x, z: ship.z }
  const limit = worldHalfSize - 2 * ship.scale
  if (limit < 0) return undefined
  const polygons = [
    ...shapes.flatMap((shape) => [
      ...others.map((other) => forbiddenArea(shape, shipBox(other))),
      ...chestList.map((chest) => forbiddenArea(shape, chestBox(chest))),
      ...circles.map((circle) => forbiddenArea(shape, {
        x: circle.x, z: circle.z, angle: 0, halfWidth: circle.radius, halfLength: circle.radius,
      })),
    ]),
    [{ x: -limit, z: -limit }, { x: limit, z: -limit }, { x: limit, z: limit }, { x: -limit, z: limit }],
  ]
  const segments = polygons.flatMap((polygon, index) => polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!
    const closest = nearestOnSegment(ship, a, b)
    const distance = (closest.x - ship.x) ** 2 + (closest.z - ship.z) ** 2
    return { a, b, index, closest, distance }
  })).sort((a, b) => a.distance - b.distance)
  let nearest: Point | undefined
  let nearestDistance = Infinity
  function consider(point: Point): void {
    const distance = (point.x - ship.x) ** 2 + (point.z - ship.z) ** 2
    if (distance >= nearestDistance || !isFree(point)) return
    nearest = point
    nearestDistance = distance
  }
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    if (segment.distance >= nearestDistance) break
    consider(segment.a)
    consider(segment.closest)
  }
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    if (segment.distance >= nearestDistance) break
    for (let j = i + 1; j < segments.length; j++) {
      const other = segments[j]!
      if (other.distance >= nearestDistance) break
      if (segment.index === other.index) continue
      const point = intersection(segment.a, segment.b, other.a, other.b)
      if (point) consider(point)
    }
  }
  return nearest
}

export function findFreePosition(
  ship: CollisionShip, players: Iterable<CollisionShip>, chests: Iterable<Point>, worldHalfSize: number,
  circles: readonly CircleObstacle[] = [], cornerRadiusPercent = 20,
): Point | undefined {
  const others = [...players].filter((other) => other !== ship && !sameFleet(ship, other))
  return findPosition([ship], others, [...chests], worldHalfSize, circles, cornerRadiusPercent)
}

export function findFreeTurnPosition(
  ship: CollisionShip, targetAngle: number, players: readonly CollisionShip[], chests: readonly Point[],
  worldHalfSize: number, circles: readonly CircleObstacle[] = [], cornerRadiusPercent = 20,
): Point | undefined {
  // The correction must leave room for the original, intermediate and final angles.
  const shapes = [
    ship,
    { x: ship.x, z: ship.z, angle: (ship.angle + targetAngle) / 2, scale: ship.scale, fleetId: ship.fleetId },
    { x: ship.x, z: ship.z, angle: targetAngle, scale: ship.scale, fleetId: ship.fleetId },
  ]
  return findPosition(shapes, players, chests, worldHalfSize, circles, cornerRadiusPercent)
}
