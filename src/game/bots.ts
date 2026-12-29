import type { MovementInput } from './ship/movement.ts'
import {
  isShipPositionFree, type CircleObstacle, type CollisionShip, type Point,
} from './ship/collision/geometry.ts'
import { findFreePosition } from './ship/collision/position.ts'

interface Position {
  x: number
  z: number
}

export function randomBotName(names: readonly string[], random: () => number = Math.random): string {
  const name = names[Math.floor(random() * names.length)]
  if (!name) throw new Error('Cannot choose a bot name from an empty list')
  return `${name} 🤖`
}

export function findBotSpawn(
  ship: CollisionShip, players: Iterable<CollisionShip>, chests: Iterable<Point>, worldHalfSize: number,
  random: () => number = Math.random, circles: readonly CircleObstacle[] = [], cornerRadiusPercent = 20,
): Point | undefined {
  const others = [...players]
  const obstacles = [...chests]
  const limit = worldHalfSize - 2 * ship.scale
  let candidate = ship
  for (let attempt = 0; attempt < 1000; attempt++) {
    candidate = {
      x: (random() * 2 - 1) * limit,
      z: (random() * 2 - 1) * limit,
      angle: ship.angle,
      scale: ship.scale,
      ...(ship.fleetId === undefined ? {} : { fleetId: ship.fleetId }),
    }
    if (isShipPositionFree(candidate, others, obstacles, worldHalfSize, circles, cornerRadiusPercent)) {
      return { x: candidate.x, z: candidate.z }
    }
  }
  return findFreePosition(candidate, others, obstacles, worldHalfSize, circles, cornerRadiusPercent)
}

export function botMovement(
  ship: Position, coins: Iterable<Position>, chests: Iterable<Position>,
): MovementInput {
  let nearest: Position | undefined
  let nearestDistance = Infinity
  for (const targets of [coins, chests]) {
    for (const target of targets) {
      const distance = (target.x - ship.x) ** 2 + (target.z - ship.z) ** 2
      if (distance < nearestDistance) {
        nearest = target
        nearestDistance = distance
      }
    }
  }
  if (!nearest || nearestDistance === 0) return { forward: 0, turn: 0 }
  return {
    forward: 1,
    turn: 0,
    aimAngle: Math.atan2(ship.x - nearest.x, ship.z - nearest.z),
  }
}
