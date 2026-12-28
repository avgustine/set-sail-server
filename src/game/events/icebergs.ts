import type { WindVelocity } from '../ship/movement.ts'
import type { CollisionShip, Point } from '../ship/collision/geometry.ts'

export const ICEBERG_RADIUS = 3
const spawnClearance = 8

export interface IcebergEntity extends Point {
  radius: number
  ttlSeconds: number
}

interface MutableMap<T> {
  readonly size: number
  entries(): Iterable<[string, T]>
  values(): Iterable<T>
  set(key: string, value: T): unknown
  delete(key: string): boolean
}

interface IcebergPlayer extends CollisionShip {
  health: number
}

export interface IcebergConfig {
  count: number
  rarity: number
  ttlSeconds: number
  boundSpawn?: 's' | 'w' | 'n' | 'e'
}

export function shipCollisionRadius(scale: number): number {
  return (Math.hypot(0.85, 2.1) + 0.5) * scale
}

export function createIcebergSystem(
  icebergs: MutableMap<IcebergEntity>,
  config: IcebergConfig,
  players: () => Iterable<[string, IcebergPlayer]>,
  chests: () => Iterable<Point>,
  worldHalfSize: number,
  createIceberg: () => IcebergEntity,
  random: () => number = Math.random,
) {
  let nextId = 0
  let contacts = new Set<string>()

  function findSpawn(center?: Point, excludeId?: string): Point | undefined {
    const ships = [...players()].filter(([, player]) => player.health > 0).map(([, player]) => player)
    const obstacles = [...chests()]
    const existing = [...icebergs.entries()]
      .filter(([id]) => id !== excludeId)
      .map(([, iceberg]) => iceberg)
    const limit = worldHalfSize - ICEBERG_RADIUS
    const edgeBandWidth = Math.min(50 - ICEBERG_RADIUS, limit * 2)
    for (let attempt = 0; attempt < 100; attempt++) {
      const acrossRandom = random()
      const sideRandom = random()
      const across = (acrossRandom * 2 - 1) * limit
      const fromEdge = sideRandom * edgeBandWidth
      const position = center ? {
        x: Math.max(-limit, Math.min(limit, center.x + Math.cos(acrossRandom * Math.PI * 2) * (15 + sideRandom * 15))),
        z: Math.max(-limit, Math.min(limit, center.z + Math.sin(acrossRandom * Math.PI * 2) * (15 + sideRandom * 15))),
      } : config.boundSpawn === 's' ? { x: across, z: limit - fromEdge }
        : config.boundSpawn === 'n' ? { x: across, z: -limit + fromEdge }
          : config.boundSpawn === 'e' ? { x: limit - fromEdge, z: across }
            : config.boundSpawn === 'w' ? { x: -limit + fromEdge, z: across }
              : { x: across, z: (sideRandom * 2 - 1) * limit }
      if (ships.some((ship) =>
        Math.hypot(position.x - ship.x, position.z - ship.z) <
          ICEBERG_RADIUS + shipCollisionRadius(ship.scale) + spawnClearance)) continue
      if (obstacles.some((chest) =>
        Math.hypot(position.x - chest.x, position.z - chest.z) <
          ICEBERG_RADIUS + Math.hypot(1.25, 1.8) + spawnClearance)) continue
      if (existing.some((other) =>
        Math.hypot(position.x - other.x, position.z - other.z) <
          ICEBERG_RADIUS + other.radius + spawnClearance)) continue
      return position
    }
    return undefined
  }

  function addIceberg(position: Point): void {
    const iceberg = createIceberg()
    iceberg.x = position.x
    iceberg.z = position.z
    iceberg.radius = ICEBERG_RADIUS
    iceberg.ttlSeconds = config.ttlSeconds
    icebergs.set(String(nextId++), iceberg)
  }

  function rollSpawn(): void {
    for (let slot = 0; slot < config.count && icebergs.size < config.count; slot++) {
      if (random() >= config.rarity) continue
      const position = findSpawn()
      if (!position) continue
      addIceberg(position)
    }
  }

  function spawnNear(x: number, z: number): boolean {
    const maxCount = Math.max(1, config.count)
    const replaceId = icebergs.size >= maxCount
      ? icebergs.entries()[Symbol.iterator]().next().value?.[0]
      : undefined
    const position = findSpawn({ x, z }, replaceId)
    if (!position) return false
    if (replaceId !== undefined) icebergs.delete(replaceId)
    addIceberg(position)
    return true
  }

  function update(
    delta: number, wind: WindVelocity,
    onCollision: (playerId: string, iceberg: IcebergEntity, normal: Point) => void,
  ): void {
    const activePlayers = [...players()]
    const nextContacts = new Set<string>()
    for (const [icebergId, iceberg] of icebergs.entries()) {
      iceberg.ttlSeconds -= delta
      if (iceberg.ttlSeconds <= 0) {
        icebergs.delete(icebergId)
        continue
      }
      iceberg.x = Math.max(-worldHalfSize + iceberg.radius,
        Math.min(worldHalfSize - iceberg.radius, iceberg.x + wind.x * 3 * delta))
      iceberg.z = Math.max(-worldHalfSize + iceberg.radius,
        Math.min(worldHalfSize - iceberg.radius, iceberg.z + wind.z * 3 * delta))

      for (const [playerId, player] of activePlayers) {
        if (player.health <= 0) continue
        const dx = player.x - iceberg.x
        const dz = player.z - iceberg.z
        const distance = Math.hypot(dx, dz)
        if (distance > iceberg.radius + shipCollisionRadius(player.scale)) continue
        const key = `${playerId}\0${icebergId}`
        nextContacts.add(key)
        if (!contacts.has(key)) {
          const angle = player.angle
          const normal = distance > 1e-8
            ? { x: dx / distance, z: dz / distance }
            : { x: -Math.sin(angle), z: -Math.cos(angle) }
          onCollision(playerId, iceberg, normal)
        }
      }
    }
    contacts = nextContacts
  }

  return { rollSpawn, spawnNear, update }
}
