import { segmentCircleIntersectionTime, type CircleObstacle, type Point } from '../ship/collision/geometry.ts'
import { isPointOnWater } from '../world-generation/islands.ts'
import type { MovementInput } from '../ship/movement.ts'
import type { FleetShip } from './fleet.ts'

const FOLLOW_DISTANCE = 7
const ARRIVAL_DISTANCE = 2
const WAYPOINT_INTERVAL_MS = 1000
const TELEPORT_DISTANCE = 60
const TELEPORT_DELAY_MS = 5000
const RING_POINTS = 16
const MAX_BLOCKERS = 4

interface NavigationState {
  lostSince?: number
  nextPathAt: number
  goal?: Point
  waypoint?: Point
}

function pathClear(start: Point, end: Point, obstacles: readonly CircleObstacle[], clearance: number): boolean {
  return obstacles.every((obstacle) => segmentCircleIntersectionTime(start, end, obstacle, clearance) === undefined)
}

export function findFleetWaypoint(
  start: Point, target: Point, obstacles: readonly CircleObstacle[], worldHalfSize: number, clearance: number,
): Point | undefined {
  if (pathClear(start, target, obstacles, clearance)) return target
  const blockers = obstacles.filter((obstacle) =>
    segmentCircleIntersectionTime(start, target, obstacle, clearance) !== undefined,
  ).slice(0, MAX_BLOCKERS)
  const points: Point[] = [start, target]
  for (const obstacle of blockers) {
    const radius = (obstacle.radius + clearance + 1) / Math.cos(Math.PI / RING_POINTS)
    for (let index = 0; index < RING_POINTS; index++) {
      const angle = index * Math.PI * 2 / RING_POINTS
      const point = { x: obstacle.x + Math.cos(angle) * radius, z: obstacle.z + Math.sin(angle) * radius }
      if (Math.abs(point.x) <= worldHalfSize && Math.abs(point.z) <= worldHalfSize &&
          isPointOnWater(point.x, point.z, obstacles, clearance)) points.push(point)
    }
  }
  const distances = points.map(() => Infinity)
  const previous = points.map(() => -1)
  const visited = new Set<number>()
  distances[0] = 0
  for (;;) {
    let current = -1
    for (let index = 0; index < points.length; index++) {
      if (!visited.has(index) && distances[index]! < (current < 0 ? Infinity : distances[current]!)) current = index
    }
    if (current < 0 || current === 1) break
    visited.add(current)
    for (let next = 1; next < points.length; next++) {
      if (visited.has(next)) continue
      const distance = distances[current]! + Math.hypot(
        points[current]!.x - points[next]!.x, points[current]!.z - points[next]!.z,
      )
      if (distance < distances[next]! && pathClear(points[current]!, points[next]!, obstacles, clearance)) {
        distances[next] = distance
        previous[next] = current
      }
    }
  }
  if (!Number.isFinite(distances[1])) return undefined
  let step = 1
  while (previous[step] !== 0 && previous[step] !== -1) step = previous[step]!
  return points[step]
}

export function createFleetNavigation() {
  const states = new Map<string, NavigationState>()

  function update(
    id: string, ship: FleetShip, owner: FleetShip, index: number, now: number,
    obstacles: readonly CircleObstacle[], worldHalfSize: number,
    teleport: () => boolean,
  ): MovementInput {
    const state = states.get(id) ?? { nextPathAt: 0 }
    states.set(id, state)
    const distance = Math.hypot(owner.x - ship.x, owner.z - ship.z)
    if (distance > TELEPORT_DISTANCE) {
      state.lostSince ??= now
      if (now - state.lostSince >= TELEPORT_DELAY_MS && teleport()) {
        delete state.lostSince
        delete state.waypoint
        state.nextPathAt = 0
        return { forward: 0, turn: 0 }
      }
    } else {
      delete state.lostSince
    }

    const sway = Math.sin(now / 4000 + index * 1.7)
    const side = (index - 2) * 2 + sway
    let goal = {
      x: owner.x + Math.sin(owner.angle) * FOLLOW_DISTANCE + Math.cos(owner.angle) * side,
      z: owner.z + Math.cos(owner.angle) * FOLLOW_DISTANCE - Math.sin(owner.angle) * side,
    }
    const clearance = (Math.hypot(0.85, 2.1) + 0.5) * ship.scale
    if (Math.abs(goal.x) > worldHalfSize || Math.abs(goal.z) > worldHalfSize ||
        !isPointOnWater(goal.x, goal.z, obstacles, clearance)) goal = { x: owner.x, z: owner.z }
    if (!state.goal || Math.hypot(state.goal.x - goal.x, state.goal.z - goal.z) > 4 ||
        now >= state.nextPathAt || (state.waypoint &&
          Math.hypot(state.waypoint.x - ship.x, state.waypoint.z - ship.z) < ARRIVAL_DISTANCE)) {
      state.goal = goal
      const waypoint = findFleetWaypoint(ship, goal, obstacles, worldHalfSize, clearance)
      if (waypoint) state.waypoint = waypoint
      else delete state.waypoint
      state.nextPathAt = now + WAYPOINT_INTERVAL_MS
    }
    const waypoint = state.waypoint
    if (!waypoint || Math.hypot(waypoint.x - ship.x, waypoint.z - ship.z) < ARRIVAL_DISTANCE) {
      return { forward: 0, turn: 0 }
    }
    return { forward: 1, turn: 0, aimAngle: Math.atan2(ship.x - waypoint.x, ship.z - waypoint.z) }
  }

  return { update, remove: (id: string) => { states.delete(id) } }
}