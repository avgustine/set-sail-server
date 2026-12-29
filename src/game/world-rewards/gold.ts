import { findFreePosition } from '../ship/collision/position.ts'
import type { CircleObstacle } from '../ship/collision/geometry.ts'
import { isPathOnWater, isPointOnWater } from '../world-generation/islands.ts'
import { clampPointToRoundedWorld, isPointInsideRoundedWorld } from '../world-boundary.ts'
import { getShipStage } from '../ship/stages.ts'
import type { ShipStageConfig } from '../../game-config.ts'

interface Position {
  x: number
  z: number
}

interface Collector extends Position {
  shipClass?: string
  angle: number
  gold: number
  health: number
  maxHealth: number
  stage: number
  scale: number
}

export interface ScatteringCoin {
  startX: number
  startZ: number
  endX: number
  endZ: number
  elapsed: number
}

const SPAWN_DISTANCE = 7
const SCATTER_DURATION = 0.6

export function getDeathGoldDropCount(gold: number): number {
  if (!Number.isSafeInteger(gold) || gold < 0) throw new RangeError('Gold must be a non-negative safe integer')
  return Math.max(4, Math.ceil(gold / 2))
}

export function grantGold(
  player: Collector, amount: number, others: Iterable<Collector>, worldHalfSize: number,
  stages: readonly ShipStageConfig[], chests: Iterable<Position>, circles: readonly CircleObstacle[] = [],
  cornerRadiusPercent = 20,
): boolean {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError('Gold amount must be a positive safe integer')
  const gold = player.gold + amount
  const stage = getShipStage(gold, stages)
  const position = stage.index === player.stage ? undefined : findFreePosition(
    { x: player.x, z: player.z, angle: player.angle, scale: stage.scale }, others, chests, worldHalfSize,
    circles, cornerRadiusPercent,
  )
  if (stage.index !== player.stage && !position) return false
  player.gold = gold
  if (position) {
    player.x = position.x
    player.z = position.z
    player.stage = stage.index
    player.scale = stage.scale
    player.maxHealth = stage.maxHealth
    player.health = stage.maxHealth
  }
  return true
}

export function collectGold(
  coins: Map<string, Position>, players: Map<string, Collector>, worldHalfSize: number, stages: readonly ShipStageConfig[],
  chests: Iterable<Position>,
  scattering?: Pick<ReadonlyMap<string, ScatteringCoin>, 'has'>,
  circles: readonly CircleObstacle[] = [],
  recipientFor?: (id: string, player: Collector) => Collector | undefined,
  cornerRadiusPercent = 20,
  stagesFor?: (player: Collector) => readonly ShipStageConfig[],
): string[] {
  const collected: string[] = []
  const obstacles = [...chests]
  for (const [coinId, coin] of coins) {
    if (scattering?.has(coinId)) continue
    let winner: Collector | undefined
    let winnerId = ''
    let nearest = Infinity
    for (const [id, player] of players) {
      const distance = (player.x - coin.x) ** 2 + (player.z - coin.z) ** 2
      if (distance > (1.2 * player.scale + 0.55) ** 2) continue
      if (distance < nearest || (distance === nearest && id < winnerId)) {
        winner = player
        winnerId = id
        nearest = distance
      }
    }
    if (winner) {
      const recipient = recipientFor ? recipientFor(winnerId, winner) : winner
      if (!recipient) continue
      if (!grantGold(
        recipient, 1,
        [...players.values()].filter((player) => player !== recipient),
        worldHalfSize, stagesFor?.(recipient) ?? stages, obstacles, circles, cornerRadiusPercent,
      )) continue
      coins.delete(coinId)
      collected.push(coinId)
    }
  }
  return collected
}

export function createGoldDrops(
  x: number, z: number, worldHalfSize: number, rewardMin: number, rewardMax: number,
  random: () => number = Math.random, circles: readonly CircleObstacle[] = [], cornerRadiusPercent = 20,
): ScatteringCoin[] {
  const count = rewardMin + Math.floor(random() * (rewardMax - rewardMin + 1))
  const rotation = random() * Math.PI * 2
  const limit = worldHalfSize - 0.55
  const start = clampPointToRoundedWorld(x, z, worldHalfSize, cornerRadiusPercent, 0.55)
  return Array.from({ length: count }, (_, i) => {
    const angle = rotation + i * Math.PI * 2 / count
    const radius = 2.2 + random()
    const squareCandidate = {
      x: Math.max(-limit, Math.min(limit, x + Math.cos(angle) * radius)),
      z: Math.max(-limit, Math.min(limit, z + Math.sin(angle) * radius)),
    }
    const candidate = clampPointToRoundedWorld(
      squareCandidate.x, squareCandidate.z, worldHalfSize, cornerRadiusPercent, 0.55,
    )
    const end = isPathOnWater(start, candidate, circles, 0.25) ? candidate : start
    return {
      startX: start.x, startZ: start.z,
      endX: end.x,
      endZ: end.z,
      elapsed: 0,
    }
  })
}

export function updateGoldDrops(
  coins: Pick<Map<string, Position>, 'get'>, scattering: Map<string, ScatteringCoin>, delta: number,
): void {
  for (const [id, drop] of scattering) {
    const coin = coins.get(id)
    if (!coin) throw new Error(`Missing scattering coin: ${id}`)
    drop.elapsed += delta
    const progress = Math.min(drop.elapsed / SCATTER_DURATION, 1)
    const eased = 1 - (1 - progress) ** 2
    coin.x = drop.startX + (drop.endX - drop.startX) * eased
    coin.z = drop.startZ + (drop.endZ - drop.startZ) * eased
    if (progress === 1) scattering.delete(id)
  }
}

export function findGoldSpawn(
  players: Iterable<Position>,
  worldHalfSize: number,
  random: () => number = Math.random,
  circles: readonly CircleObstacle[] = [],
  cornerRadiusPercent = 20,
): Position | undefined {
  const positions = Array.from(players)
  const spawnLimit = worldHalfSize - 2
  for (let attempt = 0; attempt < 1000; attempt++) {
    const x = (random() * 2 - 1) * spawnLimit
    const z = (random() * 2 - 1) * spawnLimit
    if (isPointInsideRoundedWorld(x, z, worldHalfSize, cornerRadiusPercent, 0.55) &&
      isPointOnWater(x, z, circles, 0.55) &&
      positions.every((player) => Math.hypot(player.x - x, player.z - z) >= SPAWN_DISTANCE)) {
      return { x, z }
    }
  }
  return undefined
}
