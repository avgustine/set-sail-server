import type { CircleObstacle, Point } from '../ship/collision/geometry.ts'
import { isPointOnWater } from '../world-generation/islands.ts'
import { isPointInsideRoundedWorld } from '../world-boundary.ts'

interface RumBottle extends Point {}

interface RumBottleCollector extends Point {
  health: number
  maxHealth: number
  minionLevel: number
}

interface RumBottleMap<T extends RumBottle> extends Iterable<[string, T]> {
  values(): IterableIterator<T>
  set(id: string, bottle: T): unknown
  delete(id: string): boolean
  readonly size: number
}

const COLLECTION_RADIUS = 1.75
const SPAWN_RADIUS = 1.5

export function createRumBottleSystem<
  Collector extends RumBottleCollector,
  BottleEntity extends RumBottle,
>(options: {
  bottles: RumBottleMap<BottleEntity>
  count: number
  restoreHP: number
  respawnAfterSeconds: number
  worldHalfSize: number
  cornerRadiusPercent?: number
  players: () => Iterable<[string, Collector]>
  chests: () => Iterable<Point>
  circles: () => readonly CircleObstacle[]
  createBottle: () => BottleEntity
  random?: () => number
}) {
  const pendingRespawns = Array<number>(options.count).fill(0)
  const random = options.random ?? Math.random
  let nextBottleId = 0
  let nextSpawnAttempt = 0

  function findSpawn(): Point | undefined {
    const limit = options.worldHalfSize - 2
    const existing = [...options.bottles.values()]
    const chests = [...options.chests()]
    const circles = options.circles()
    const players = [...options.players()].map(([, player]) => player)
    for (let attempt = 0; attempt < 1000; attempt++) {
      const x = (random() * 2 - 1) * limit
      const z = (random() * 2 - 1) * limit
      if (!isPointInsideRoundedWorld(x, z, options.worldHalfSize, options.cornerRadiusPercent ?? 20, SPAWN_RADIUS)) continue
      if (!isPointOnWater(x, z, circles, SPAWN_RADIUS)) continue
      if (existing.some((bottle) => Math.hypot(bottle.x - x, bottle.z - z) < 4)) continue
      if (chests.some((chest) => Math.hypot(chest.x - x, chest.z - z) < 4)) continue
      if (players.some((player) => Math.hypot(player.x - x, player.z - z) < 7)) continue
      return { x, z }
    }
    return undefined
  }

  function update(now: number): void {
    if (now < nextSpawnAttempt) return
    for (let index = pendingRespawns.length - 1; index >= 0; index--) {
      const deadline = pendingRespawns[index]
      if (deadline === undefined || now < deadline) continue
      if (options.bottles.size >= options.count) {
        pendingRespawns.splice(index, 1)
        continue
      }
      const position = findSpawn()
      if (!position) {
        console.error('Unable to find a rum bottle spawn location; retrying in one second')
        nextSpawnAttempt = now + 1000
        return
      }
      const bottle = options.createBottle()
      bottle.x = position.x
      bottle.z = position.z
      options.bottles.set(String(nextBottleId++), bottle)
      pendingRespawns.splice(index, 1)
    }
  }

  function collect(now: number): string[] {
    const collected: string[] = []
    for (const [bottleId, bottle] of options.bottles) {
      let winner: Collector | undefined
      let winnerId: string | undefined
      let winnerDistance = Infinity
      for (const [playerId, player] of options.players()) {
        if (player.health <= 0 || player.health >= player.maxHealth) continue
        const distance = Math.hypot(player.x - bottle.x, player.z - bottle.z)
        if (distance > COLLECTION_RADIUS + player.minionLevel * 0.2) continue
        if (distance < winnerDistance || (distance === winnerDistance && playerId < (winnerId ?? ''))) {
          winner = player
          winnerId = playerId
          winnerDistance = distance
        }
      }
      if (!winner) continue
      winner.health = Math.min(winner.maxHealth, winner.health + options.restoreHP)
      options.bottles.delete(bottleId)
      pendingRespawns.push(now + options.respawnAfterSeconds * 1000)
      collected.push(bottleId)
    }
    return collected
  }

  return { update, collect }
}
