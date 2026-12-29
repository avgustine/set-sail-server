import type { CircleObstacle } from '../ship/collision/geometry.ts'
import { isPointOnWater } from '../world-generation/islands.ts'
import { isPointInsideRoundedWorld } from '../world-boundary.ts'

interface Position {
  x: number
  z: number
}

export interface Chest extends Position {
  hits: number
}

interface ChestMap extends Iterable<[string, Chest]> {
  get(id: string): Chest | undefined
  set(id: string, value: Chest): unknown
  delete(id: string): boolean
}

export const CHEST_HITS = 5
export const CHEST_HALF_WIDTH = 0.9
export const CHEST_HALF_LENGTH = 0.7

export function createChestSystem(
  chests: ChestMap,
  players: () => Iterable<Position>,
  count: number,
  respawnSeconds: number,
  worldHalfSize: number,
  createChest: () => Chest,
  onDestroyed: (x: number, z: number) => void,
  random: () => number = Math.random,
  circles: readonly CircleObstacle[] = [],
  cornerRadiusPercent = 20,
) {
  const pending = Array<number>(count).fill(0)
  let nextChestId = 0
  let nextSpawnAttempt = 0

  function update(now: number): void {
    if (now < nextSpawnAttempt) return
    for (let i = pending.length - 1; i >= 0; i--) {
      const deadline = pending[i]
      if (deadline === undefined || now < deadline) continue
      let position: Position | undefined
      const limit = worldHalfSize - 3
      const playerDistance = Math.min(10, limit)
      for (let attempt = 0; attempt < 1000; attempt++) {
        const x = (random() * 2 - 1) * limit
        const z = (random() * 2 - 1) * limit
        let blocked = false
        for (const player of players()) {
          if (Math.hypot(x - player.x, z - player.z) < playerDistance) {
            blocked = true
            break
          }
        }
        if (blocked) continue
        for (const [, chest] of chests) {
          if (Math.hypot(x - chest.x, z - chest.z) < 4) {
            blocked = true
            break
          }
        }
        if (blocked) continue
        if (!isPointInsideRoundedWorld(
          x, z, worldHalfSize, cornerRadiusPercent, Math.hypot(CHEST_HALF_WIDTH, CHEST_HALF_LENGTH),
        )) continue
        if (!isPointOnWater(x, z, circles, Math.hypot(CHEST_HALF_WIDTH, CHEST_HALF_LENGTH))) continue
        position = { x, z }
        break
      }
      if (!position) {
        console.error('Unable to find a chest spawn location; retrying in one second')
        nextSpawnAttempt = now + 1000
        return
      }
      const chest = createChest()
      chest.x = position.x
      chest.z = position.z
      chest.hits = 0
      chests.set(String(nextChestId++), chest)
      pending.splice(i, 1)
    }
  }

  function hit(id: string, now: number): void {
    const chest = chests.get(id)
    if (!chest) throw new Error(`Missing chest: ${id}`)
    chest.hits++
    if (chest.hits < CHEST_HITS) return
    chests.delete(id)
    pending.push(now + respawnSeconds * 1000)
    onDestroyed(chest.x, chest.z)
  }

  return { update, hit }
}
