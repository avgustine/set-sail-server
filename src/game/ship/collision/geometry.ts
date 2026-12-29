import { CHEST_HALF_LENGTH, CHEST_HALF_WIDTH } from '../../world-rewards/chests.ts'
import { pointTouchesPolygon, sweepPolygon } from './polygon.ts'

export interface Point {
  x: number
  z: number
}

export interface CircleObstacle extends Point {
  radius: number
  points?: readonly Point[]
}

export interface CollisionShip extends Point {
  angle: number
  scale: number
  fleetId?: string | undefined
}

export function sameFleet(first: { fleetId?: string | undefined }, second: { fleetId?: string | undefined }): boolean {
  return !!first.fleetId && first.fleetId === second.fleetId
}

export interface Box extends Point {
  angle: number
  halfWidth: number
  halfLength: number
}

export const EPSILON = 1e-8
const CONTACT_MARGIN = 1e-6
const SHIP_HALF_WIDTH = 0.85
const SHIP_HALF_LENGTH = 2.1
const SHIP_CENTER_OFFSET = 0.5

export function shipBox(ship: CollisionShip): Box {
  return {
    x: ship.x - Math.sin(ship.angle) * SHIP_CENTER_OFFSET * ship.scale,
    z: ship.z - Math.cos(ship.angle) * SHIP_CENTER_OFFSET * ship.scale,
    angle: ship.angle,
    halfWidth: SHIP_HALF_WIDTH * ship.scale, halfLength: SHIP_HALF_LENGTH * ship.scale,
  }
}

export function chestBox(chest: Point): Box {
  return { x: chest.x, z: chest.z, angle: 0, halfWidth: CHEST_HALF_WIDTH, halfLength: CHEST_HALF_LENGTH }
}

export function axes(box: Box): [Point, Point] {
  const sin = Math.sin(box.angle)
  const cos = Math.cos(box.angle)
  return [{ x: cos, z: -sin }, { x: sin, z: cos }]
}

function dot(a: Point, b: Point): number {
  return a.x * b.x + a.z * b.z
}

function radius(box: Box, axis: Point): number {
  const [width, length] = axes(box)
  return box.halfWidth * Math.abs(dot(width, axis)) + box.halfLength * Math.abs(dot(length, axis))
}

function overlaps(first: Box, second: Box): boolean {
  const difference = { x: second.x - first.x, z: second.z - first.z }
  return [...axes(first), ...axes(second)].every((axis) =>
    Math.abs(dot(difference, axis)) < radius(first, axis) + radius(second, axis) - EPSILON,
  )
}

function overlapsCircle(box: Box, circle: CircleObstacle): boolean {
  const difference = { x: circle.x - box.x, z: circle.z - box.z }
  const [width, length] = axes(box)
  const widthDistance = Math.max(-box.halfWidth, Math.min(box.halfWidth, dot(difference, width)))
  const lengthDistance = Math.max(-box.halfLength, Math.min(box.halfLength, dot(difference, length)))
  const nearest = {
    x: box.x + width.x * widthDistance + length.x * lengthDistance,
    z: box.z + width.z * widthDistance + length.z * lengthDistance,
  }
  const dx = circle.x - nearest.x
  const dz = circle.z - nearest.z
  return dx * dx + dz * dz < circle.radius * circle.radius - EPSILON
}

export function isShipPositionFree(
  ship: CollisionShip, players: Iterable<CollisionShip>, chests: Iterable<Point>, worldHalfSize: number,
  circles: Iterable<CircleObstacle> = [],
): boolean {
  const limit = worldHalfSize - 2 * ship.scale
  if (Math.abs(ship.x) > limit + EPSILON || Math.abs(ship.z) > limit + EPSILON) return false
  const box = shipBox(ship)
  for (const other of players) {
    if (other !== ship && !sameFleet(ship, other) && overlaps(box, shipBox(other))) return false
  }
  for (const chest of chests) {
    if (overlaps(box, chestBox(chest))) return false
  }
  for (const circle of circles) {
    if (circle.points
      ? pointTouchesPolygon(ship, circle, (Math.hypot(SHIP_HALF_WIDTH, SHIP_HALF_LENGTH) + SHIP_CENTER_OFFSET) * ship.scale)
      : overlapsCircle(box, circle)) return false
  }
  return true
}

export function movingCircleCollision(
  start: Point, dx: number, dz: number, circle: CircleObstacle, movingRadius: number,
): { time: number, normal: Point } | undefined {
  if (circle.points) return sweepPolygon(start, dx, dz, circle, movingRadius)
  const fromCircle = { x: start.x - circle.x, z: start.z - circle.z }
  const combinedRadius = circle.radius + movingRadius
  const a = dx * dx + dz * dz
  if (a <= EPSILON) return undefined
  const c = fromCircle.x * fromCircle.x + fromCircle.z * fromCircle.z - combinedRadius * combinedRadius
  if (c <= 0) {
    const distance = Math.hypot(fromCircle.x, fromCircle.z)
    if (distance <= EPSILON) return undefined
    const normal = { x: -fromCircle.x / distance, z: -fromCircle.z / distance }
    return dx * normal.x + dz * normal.z > EPSILON ? { time: 0, normal } : undefined
  }
  const b = 2 * (fromCircle.x * dx + fromCircle.z * dz)
  const discriminant = b * b - 4 * a * c
  if (discriminant < 0) return undefined
  const time = (-b - Math.sqrt(discriminant)) / (2 * a)
  if (time < -EPSILON || time > 1 + EPSILON) return undefined
  const hitX = fromCircle.x + dx * time
  const hitZ = fromCircle.z + dz * time
  const distance = Math.hypot(hitX, hitZ)
  if (distance <= EPSILON) return undefined
  return {
    time: Math.max(0, time),
    normal: { x: -hitX / distance, z: -hitZ / distance },
  }
}

export function segmentCircleIntersectionTime(
  start: Point, end: Point, circle: CircleObstacle, clearance = 0,
): number | undefined {
  const dx = end.x - start.x
  const dz = end.z - start.z
  if (circle.points) return sweepPolygon(start, dx, dz, circle, clearance)?.time
  const combinedRadius = circle.radius + clearance
  const fromCircle = { x: start.x - circle.x, z: start.z - circle.z }
  const c = fromCircle.x * fromCircle.x + fromCircle.z * fromCircle.z - combinedRadius * combinedRadius
  if (c <= 0) return 0
  const a = dx * dx + dz * dz
  if (a <= EPSILON) return undefined
  const b = 2 * (fromCircle.x * dx + fromCircle.z * dz)
  const discriminant = b * b - 4 * a * c
  if (discriminant < 0) return undefined
  const time = (-b - Math.sqrt(discriminant)) / (2 * a)
  return time >= -EPSILON && time <= 1 + EPSILON ? Math.max(0, time) : undefined
}

export function sweep(first: Box, second: Box, dx: number, dz: number): { time: number, normal: Point } | undefined {
  const difference = { x: second.x - first.x, z: second.z - first.z }
  const separatingAxes = [...axes(first), ...axes(second)]
  let separation = -Infinity
  let closestNormal: Point | undefined
  for (const axis of separatingAxes) {
    const distance = dot(difference, axis)
    const gap = Math.abs(distance) - radius(first, axis) - radius(second, axis)
    if (gap > separation) {
      separation = gap
      closestNormal = distance >= 0 ? axis : { x: -axis.x, z: -axis.z }
    }
  }
  if (separation <= CONTACT_MARGIN && closestNormal) {
    return dx * closestNormal.x + dz * closestNormal.z > EPSILON
      ? { time: 0, normal: closestNormal }
      : undefined
  }
  let entry = -Infinity
  let exit = Infinity
  let normal: Point | undefined
  for (const axis of separatingAxes) {
    const distance = dot(difference, axis)
    const extent = radius(first, axis) + radius(second, axis) + CONTACT_MARGIN
    const velocity = dx * axis.x + dz * axis.z
    if (Math.abs(velocity) < EPSILON) {
      if (Math.abs(distance) >= extent - EPSILON) return undefined
      continue
    }
    const near = (distance - extent) / velocity
    const far = (distance + extent) / velocity
    const axisEntry = Math.min(near, far)
    if (axisEntry > entry) {
      entry = axisEntry
      normal = velocity > 0 ? axis : { x: -axis.x, z: -axis.z }
    }
    exit = Math.min(exit, Math.max(near, far))
  }
  if (!normal || entry > exit || exit <= 0 || entry > 1 || entry < -EPSILON) return undefined
  return { time: Math.max(0, entry), normal }
}

export function isShipPathClear(
  ship: CollisionShip, destination: Point, players: Iterable<CollisionShip>, chests: Iterable<Point>,
  circles: Iterable<CircleObstacle> = [],
): boolean {
  const dx = destination.x - ship.x
  const dz = destination.z - ship.z
  if (dx === 0 && dz === 0) return true
  const box = shipBox(ship)
  for (const other of players) {
    if (other !== ship && !sameFleet(ship, other) && sweep(box, shipBox(other), dx, dz)) return false
  }
  for (const chest of chests) {
    if (sweep(box, chestBox(chest), dx, dz)) return false
  }
  const shipRadius = (Math.hypot(0.85, 2.1) + 0.5) * ship.scale
  for (const circle of circles) {
    if (movingCircleCollision(ship, dx, dz, circle, shipRadius)) return false
  }
  return true
}

export function maxTurnShift(ship: CollisionShip, angle: number): number {
  const box = shipBox(ship)
  const radius = Math.hypot(box.halfWidth, box.halfLength) + Math.hypot(box.x - ship.x, box.z - ship.z)
  // Bound the correction by the maximum distance a hull point travels while turning.
  return 2 * radius * Math.sin(Math.abs(angle) / 2) + CONTACT_MARGIN
}
