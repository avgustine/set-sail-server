import type { CircleObstacle, Point } from '../ship/collision/geometry.ts'
import { isPointOnWater } from '../world-generation/islands.ts'
import { isPointInsideRoundedWorld } from '../world-boundary.ts'

export interface Diamond extends Point {}

interface DiamondCollector extends Point {
  fleetId: string
  minionLevel: number
  health: number
  diamonds: number
}

interface DiamondMap<T extends Diamond> extends Iterable<[string, T]> {
  values(): IterableIterator<T>
  get(id: string): T | undefined
  set(id: string, diamond: T): unknown
  delete(id: string): boolean
  clear(): void
  readonly size: number
}

const COLLECTION_RADIUS = 1.75

export function createDiamondSystem<Collector extends DiamondCollector, DiamondEntity extends Diamond>(options: {
  diamonds: DiamondMap<DiamondEntity>
  count: number
  respawnSeconds: number
  worldHalfSize: number
  cornerRadiusPercent?: number
  players: () => Iterable<[string, Collector]>
  chests: () => Iterable<Point>
  circles: () => readonly CircleObstacle[]
  createDiamond: () => DiamondEntity
  isEligibleOwner: (ownerId: string) => boolean
  random?: () => number
}) {
  const pending = Array<number>(options.count).fill(0)
  let nextDiamondId = 0
  let nextSpawnAttempt = 0
  const random = options.random ?? Math.random

  function eligibleOwnerIds(): string[] {
    return [...options.players()].filter(([id, player]) =>
      player.health > 0 && player.minionLevel === 0 && options.isEligibleOwner(id),
    ).map(([id]) => id)
  }

  function findSpawn(): Point | undefined {
    const limit = options.worldHalfSize - 2
    const existing = [...options.diamonds.values()]
    const chests = [...options.chests()] as readonly Point[]
    const circles = options.circles()
    const players = [...options.players()].map(([, player]) => player)
    for (let attempt = 0; attempt < 1000; attempt++) {
      const x = (random() * 2 - 1) * limit
      const z = (random() * 2 - 1) * limit
      if (!isPointInsideRoundedWorld(x, z, options.worldHalfSize, options.cornerRadiusPercent ?? 20, 1.5)) continue
      if (!isPointOnWater(x, z, circles, 1.5)) continue
      if (existing.some((diamond) => Math.hypot(diamond.x - x, diamond.z - z) < 5)) continue
      if (chests.some((chest) => Math.hypot(chest.x - x, chest.z - z) < 4)) continue
      if (players.some((player) => Math.hypot(player.x - x, player.z - z) < 7)) continue
      return { x, z }
    }
    return undefined
  }

  function update(now: number): void {
    if (eligibleOwnerIds().length === 0) {
      options.diamonds.clear()
      pending.fill(0)
      nextSpawnAttempt = 0
      return
    }
    if (now < nextSpawnAttempt) return
    for (let index = pending.length - 1; index >= 0; index--) {
      const deadline = pending[index]
      if (deadline === undefined || now < deadline) continue
      const position = findSpawn()
      if (!position) {
        nextSpawnAttempt = now + 1000
        return
      }
      const diamond = options.createDiamond()
      diamond.x = position.x
      diamond.z = position.z
      options.diamonds.set(String(nextDiamondId++), diamond)
      pending.splice(index, 1)
    }
  }

  function collect(): string[] {
    const collected: string[] = []
    const eligibleIds = new Set(eligibleOwnerIds().map((id) => id))
    const owners = new Map<string, Collector>()
    for (const [id, player] of options.players()) {
      if (player.minionLevel === 0 && eligibleIds.has(id)) owners.set(id, player)
    }
    for (const [diamondId, diamond] of options.diamonds) {
      let winner: Collector | undefined
      let winnerId: string | undefined
      for (const [shipId, ship] of options.players()) {
        if (ship.health <= 0) continue
        const belongsToEligibleOwner = ship.minionLevel === 0
          ? eligibleIds.has(shipId)
          : eligibleIds.has(ship.fleetId)
        if (!belongsToEligibleOwner) continue
        const distance = Math.hypot(ship.x - diamond.x, ship.z - diamond.z)
        if (distance > COLLECTION_RADIUS + ship.minionLevel * 0.2) continue
        const ownerId = ship.minionLevel === 0 ? shipId : ship.fleetId
        const owner = owners.get(ownerId)
        if (!owner) continue
        if (!winner || distance < Math.hypot(winner.x - diamond.x, winner.z - diamond.z)) {
          winner = owner
          winnerId = ownerId
        }
      }
      if (!winner || winnerId === undefined) continue
      winner.diamonds = (winner.diamonds ?? 0) + 1
      options.diamonds.delete(diamondId)
      if (pending.length > 0) pending.shift()
      pending.push(nowMs() + options.respawnSeconds * 1000)
      collected.push(diamondId)
    }
    return collected
  }

  let clock = 0
  function nowMs(): number { return clock }
  function collectAt(now: number): string[] {
    clock = now
    return collect()
  }

  return { update, collect: collectAt }
}
