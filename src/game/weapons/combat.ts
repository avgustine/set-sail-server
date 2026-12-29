import { getWeapon } from './weapons.ts'
import { getShipStage } from '../ship/stages.ts'
import { CHEST_HALF_LENGTH, CHEST_HALF_WIDTH, type Chest } from '../world-rewards/chests.ts'
import type { ShipStageConfig } from '../../game-config.ts'
import { sameFleet, segmentCircleIntersectionTime, type CircleObstacle } from '../ship/collision/geometry.ts'

interface EntityMap<T> extends Iterable<[string, T]> {
  get(id: string): T | undefined
  set(id: string, value: T): unknown
  delete(id: string): boolean
}

export interface CombatPlayer {
  x: number
  z: number
  angle: number
  health: number
  gold: number
  scale: number
  weaponId: string
  fleetId?: string
  minionLevel?: number
}

export interface Projectile {
  ownerId: string
  weaponId: string
  x: number
  z: number
  angle: number
}

export interface ImpactPosition {
  x: number
  z: number
}

interface ProjectileData {
  remaining: number
  startX: number
  startZ: number
}

const SHIP_HALF_WIDTH = 0.85
const SHIP_HALF_LENGTH = 1.6

function intersectionTime(
  startX: number, startZ: number, endX: number, endZ: number,
  target: { x: number, z: number }, halfWidth: number, halfLength: number, radius: number,
): number {
  let entry = 0
  let exit = 1
  const axes: [number, number, number, number][] = [
    [startX, endX, target.x, halfWidth + radius],
    [startZ, endZ, target.z, halfLength + radius],
  ]
  for (const [start, end, center, halfSize] of axes) {
    const direction = end - start
    if (direction === 0) {
      if (Math.abs(start - center) > halfSize) return Infinity
      continue
    }
    const first = (center - halfSize - start) / direction
    const second = (center + halfSize - start) / direction
    entry = Math.max(entry, Math.min(first, second))
    exit = Math.min(exit, Math.max(first, second))
  }
  return entry <= exit ? entry : Infinity
}

export function hasTargetAhead(
  id: string, player: CombatPlayer, players: Iterable<[string, CombatPlayer]>, chests: Iterable<Chest>,
  circles: readonly CircleObstacle[] = [],
): boolean {
  const weapon = getWeapon(player.weaponId)
  const range = weapon.muzzleOffset * player.scale + weapon.speed * weapon.lifetime
  const endX = player.x - Math.sin(player.angle) * range
  const endZ = player.z - Math.cos(player.angle) * range
  const targetIsReachable = (target: { x: number, z: number }, halfWidth: number, halfLength: number) => {
    const time = intersectionTime(player.x, player.z, endX, endZ, target, halfWidth, halfLength, weapon.radius)
    return time !== Infinity && circles.every((circle) =>
      (segmentCircleIntersectionTime({ x: player.x, z: player.z }, { x: endX, z: endZ }, circle, weapon.radius)
        ?? Infinity) > time,
    )
  }
  for (const [otherId, other] of players) {
    if (otherId !== id && !sameFleet(player, other) && other.health > 0 && targetIsReachable(
      other, SHIP_HALF_WIDTH * other.scale, SHIP_HALF_LENGTH * other.scale,
    )) return true
  }
  for (const chest of chests) {
    if (targetIsReachable(chest, CHEST_HALF_WIDTH, CHEST_HALF_LENGTH)) return true
  }
  return false
}

export function createCombat(
  players: EntityMap<CombatPlayer>,
  projectiles: EntityMap<Projectile>,
  createProjectile: () => Projectile,
  onHit: (attackerId: string, targetId: string, remainingHealth: number, impact: ImpactPosition) => void,
  worldHalfSize: number,
  chests: EntityMap<Chest>,
  onChestHit: (chestId: string, impact: ImpactPosition) => void,
  stages: readonly ShipStageConfig[],
  circles: readonly CircleObstacle[] = [],
) {
  const lastShots = new Map<string, number>()
  const projectileData = new Map<string, ProjectileData>()
  let nextProjectileId = 0

  function fire(ownerId: string, now: number, fireRatePerSecond?: number): 'fired' | 'cooldown' | 'unavailable' {
    const player = players.get(ownerId)
    if (!player || player.health <= 0) return 'unavailable'
    const weapon = getWeapon(player.weaponId)
    const lastShot = lastShots.get(ownerId)
    if (fireRatePerSecond !== undefined &&
        (!Number.isFinite(fireRatePerSecond) || fireRatePerSecond <= 0)) {
      throw new RangeError('fireRatePerSecond must be a positive finite number')
    }
    const cooldownMs = Math.max(weapon.cooldownMs, fireRatePerSecond ? 1000 / fireRatePerSecond : 0)
    if (lastShot !== undefined && now - lastShot < cooldownMs) return 'cooldown'

    const stage = getShipStage(player.gold, stages)
    const minionStage = player.minionLevel ? stages[player.minionLevel - 1] : undefined
    const cannonCount = minionStage?.cannons ?? stage.cannons
    for (let i = cannonCount - 1; i >= 0; i--) {
      const offset = weapon.muzzleOffset * player.scale - i * 0.8
      const projectile = createProjectile()
      projectile.ownerId = ownerId
      projectile.weaponId = weapon.id
      projectile.angle = player.angle
      projectile.x = player.x - Math.sin(player.angle) * offset
      projectile.z = player.z - Math.cos(player.angle) * offset
      const id = String(nextProjectileId++)
      projectiles.set(id, projectile)
      projectileData.set(id, { remaining: weapon.lifetime, startX: player.x, startZ: player.z })
    }
    lastShots.set(ownerId, now)
    return 'fired'
  }

  function update(delta: number): void {
    for (const [id, projectile] of projectiles) {
      const data = projectileData.get(id)
      if (!data) throw new Error(`Missing projectile data: ${id}`)
      const weapon = getWeapon(projectile.weaponId)
      const distance = weapon.speed * Math.min(delta, data.remaining)
      const endX = projectile.x - Math.sin(projectile.angle) * distance
      const endZ = projectile.z - Math.cos(projectile.angle) * distance
      const islandTime = circles.reduce((nearest, circle) => Math.min(nearest,
        segmentCircleIntersectionTime(
          { x: data.startX, z: data.startZ }, { x: endX, z: endZ }, circle, weapon.radius,
        ) ?? Infinity,
      ), Infinity)
      let closestId: string | undefined
      let closestType: 'player' | 'chest' | undefined
      let closestTime = Infinity
      for (const [targetId, target] of players) {
        if (targetId === projectile.ownerId || target.health <= 0) continue
        const owner = players.get(projectile.ownerId)
        if (owner && sameFleet(owner, target)) continue
        const time = intersectionTime(
          data.startX, data.startZ, endX, endZ, target,
          SHIP_HALF_WIDTH * target.scale, SHIP_HALF_LENGTH * target.scale, weapon.radius,
        )
        if (time < closestTime || (time !== Infinity && time === closestTime && targetId < (closestId ?? ''))) {
          closestTime = time
          closestId = targetId
          closestType = 'player'
        }
      }
      for (const [chestId, chest] of chests) {
        const time = intersectionTime(
          data.startX, data.startZ, endX, endZ, chest, CHEST_HALF_WIDTH, CHEST_HALF_LENGTH, weapon.radius,
        )
        if (time < closestTime ||
            (time !== Infinity && time === closestTime && closestType === 'chest' && chestId < (closestId ?? ''))) {
          closestTime = time
          closestId = chestId
          closestType = 'chest'
        }
      }

      if (islandTime !== Infinity && islandTime <= closestTime) {
        projectiles.delete(id)
        projectileData.delete(id)
        continue
      }

      if (closestId !== undefined) {
        const impact = {
          x: data.startX + (endX - data.startX) * closestTime,
          z: data.startZ + (endZ - data.startZ) * closestTime,
        }
        projectiles.delete(id)
        projectileData.delete(id)
        if (closestType === 'chest') {
          onChestHit(closestId, impact)
          continue
        }
        const target = players.get(closestId)
        if (!target) throw new Error(`Missing projectile target: ${closestId}`)
        target.health = Math.max(0, target.health - weapon.damage)
        onHit(projectile.ownerId, closestId, target.health, impact)
        continue
      }

      projectile.x = endX
      projectile.z = endZ
      data.startX = endX
      data.startZ = endZ
      data.remaining -= delta
      if (data.remaining <= 0 || Math.abs(endX) > worldHalfSize || Math.abs(endZ) > worldHalfSize) {
        projectiles.delete(id)
        projectileData.delete(id)
      }
    }
  }

  function removePlayer(id: string): void {
    lastShots.delete(id)
    for (const [projectileId, projectile] of projectiles) {
      if (projectile.ownerId === id) {
        projectiles.delete(projectileId)
        projectileData.delete(projectileId)
      }
    }
  }

  return { fire, update, removePlayer }
}
