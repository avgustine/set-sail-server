import type { MovementInput } from './ship/movement.ts'
import {
  isShipPositionFree, type CircleObstacle, type CollisionShip, type Point,
} from './ship/collision/geometry.ts'
import { findFreePosition } from './ship/collision/position.ts'

interface Position {
  x: number
  z: number
}

export type BotStrategy = 'collector' | 'killer'

export interface BotTarget extends Position {
  id: string
  fleetId?: string
  health: number
}

export function randomBotStrategy(random: () => number = Math.random): BotStrategy {
  return random() < 0.5 ? 'collector' : 'killer'
}

export function nearestBotTarget(
  botId: string,
  ship: Position & { fleetId?: string },
  targets: Iterable<BotTarget>,
): BotTarget | undefined {
  let nearest: BotTarget | undefined
  let nearestDistance = Infinity
  for (const target of targets) {
    if (target.id === botId || target.health <= 0) continue
    if (ship.fleetId !== undefined && target.fleetId === ship.fleetId) continue
    const distance = (target.x - ship.x) ** 2 + (target.z - ship.z) ** 2
    if (distance < nearestDistance) {
      nearest = target
      nearestDistance = distance
    }
  }
  return nearest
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
  strategy: BotStrategy = 'collector',
  players: Iterable<BotTarget> = [],
  rumBottles: Iterable<Position> = [],
): MovementInput {
  let nearestBottle: Position | undefined
  let nearestBottleDistance = Infinity
  for (const bottle of rumBottles) {
    const distance = (bottle.x - ship.x) ** 2 + (bottle.z - ship.z) ** 2
    if (distance < nearestBottleDistance) {
      nearestBottle = bottle
      nearestBottleDistance = distance
    }
  }
  if (nearestBottle) {
    if (nearestBottleDistance === 0) return { forward: 0, turn: 0 }
    return {
      forward: 1,
      turn: 0,
      aimAngle: Math.atan2(ship.x - nearestBottle.x, ship.z - nearestBottle.z),
    }
  }
  if (strategy === 'killer') {
    const target = nearestBotTarget('', ship, players)
    if (!target || ((target.x - ship.x) ** 2 + (target.z - ship.z) ** 2) === 0) {
      return { forward: 0, turn: 0 }
    }
    return {
      forward: 1,
      turn: 0,
      aimAngle: Math.atan2(ship.x - target.x, ship.z - target.z),
    }
  }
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
