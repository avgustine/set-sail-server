import { findFreePosition } from '../ship/collision/position.ts'
import { getShipStage } from '../ship/stages.ts'
import type { ShipStageConfig } from '../../game-config.ts'

interface Position {
  x: number
  z: number
}

interface Collector extends Position {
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

export function collectGold(
  coins: Map<string, Position>, players: Map<string, Collector>, worldHalfSize: number, stages: readonly ShipStageConfig[],
  chests: Iterable<Position>,
  scattering?: Pick<ReadonlyMap<string, ScatteringCoin>, 'has'>,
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
      const stage = getShipStage(winner.gold + 1, stages)
      const position = stage.index === winner.stage ? undefined : findFreePosition(
        { x: winner.x, z: winner.z, angle: winner.angle, scale: stage.scale },
        [...players].filter(([id]) => id !== winnerId).map(([, player]) => player),
        obstacles, worldHalfSize,
      )
      if (stage.index !== winner.stage && !position) continue
      coins.delete(coinId)
      collected.push(coinId)
      winner.gold++
      if (stage.index !== winner.stage) {
        if (!position) throw new Error('Missing position for ship growth')
        winner.x = position.x
        winner.z = position.z
        winner.stage = stage.index
        winner.scale = stage.scale
        winner.maxHealth = stage.maxHealth
        winner.health = stage.maxHealth
      }
    }
  }
  return collected
}

export function createGoldDrops(
  x: number, z: number, worldHalfSize: number, rewardMin: number, rewardMax: number,
  random: () => number = Math.random,
): ScatteringCoin[] {
  const count = rewardMin + Math.floor(random() * (rewardMax - rewardMin + 1))
  const rotation = random() * Math.PI * 2
  const limit = worldHalfSize - 0.55
  return Array.from({ length: count }, (_, i) => {
    const angle = rotation + i * Math.PI * 2 / count
    const radius = 2.2 + random()
    return {
      startX: x, startZ: z,
      endX: Math.max(-limit, Math.min(limit, x + Math.cos(angle) * radius)),
      endZ: Math.max(-limit, Math.min(limit, z + Math.sin(angle) * radius)),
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
): Position | undefined {
  const positions = Array.from(players)
  const spawnLimit = worldHalfSize - 2
  for (let attempt = 0; attempt < 1000; attempt++) {
    const x = (random() * 2 - 1) * spawnLimit
    const z = (random() * 2 - 1) * spawnLimit
    if (positions.every((player) => Math.hypot(player.x - x, player.z - z) >= SPAWN_DISTANCE)) {
      return { x, z }
    }
  }
  return undefined
}
