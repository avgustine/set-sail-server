import type { ShipStageConfig } from '../../game-config.ts'
import { findFreePosition } from '../ship/collision/position.ts'
import type { CircleObstacle, CollisionShip, Point } from '../ship/collision/geometry.ts'
import { getShipStage } from '../ship/stages.ts'
import { randomMinionName } from './names.ts'
import { createFleetNavigation } from './navigation.ts'
import type { MovementInput } from '../ship/movement.ts'

export interface FleetShip extends CollisionShip {
  name: string
  fleetId: string
  minionLevel: number
  gold: number
  health: number
  maxHealth: number
  stage: number
  burning: boolean
  frozen: boolean
  weaponId: string
}

interface FleetPlayers<Ship extends FleetShip> extends Iterable<[string, Ship]> {
  get(id: string): Ship | undefined
  set(id: string, ship: Ship): unknown
  values(): IterableIterator<Ship>
}

export type HireResult =
  | { ok: true, minionId: string }
  | { ok: false, reason: 'unavailable' | 'stage_required' | 'insufficient_gold' | 'fleet_full' | 'no_space' }

export const MAX_MINIONS = 5
const MAX_SPAWN_DISTANCE = 20
const lateralOffsets = [0, -4, 4, -8, 8] as const

export function findFleetSpawn(
  owner: FleetShip, ship: FleetShip, index: number, players: Iterable<FleetShip>, chests: Iterable<Point>,
  worldHalfSize: number, obstacles: readonly CircleObstacle[],
): Point | undefined {
  const others = [...players]
  const chestList = [...chests]
  const backwardX = Math.sin(owner.angle)
  const backwardZ = Math.cos(owner.angle)
  const sideX = Math.cos(owner.angle)
  const sideZ = -Math.sin(owner.angle)
  for (const extraDistance of [0, 4, 8]) {
    const distance = Math.max(6, owner.scale * 2.6 + 3) + extraDistance
    const side = lateralOffsets[index % lateralOffsets.length]!
    const desired = {
      ...ship,
      x: owner.x + backwardX * distance + sideX * side,
      z: owner.z + backwardZ * distance + sideZ * side,
    }
    const position = findFreePosition(desired, others, chestList, worldHalfSize, obstacles)
    if (!position) continue
    const dx = position.x - owner.x
    const dz = position.z - owner.z
    if (Math.hypot(dx, dz) <= MAX_SPAWN_DISTANCE && dx * backwardX + dz * backwardZ > 0) return position
  }
  return undefined
}

export function createFleetSystem<Ship extends FleetShip>(options: {
  players: FleetPlayers<Ship>
  createShip: () => Ship
  stages: readonly ShipStageConfig[]
  price: number
  worldHalfSize: number
  chests: () => Iterable<Point>
  obstacles: () => readonly CircleObstacle[]
  onSpawn: (id: string) => void
  onTeleport?: (id: string, ownerId: string, previous: Point, position: Point) => void
  random?: () => number
}) {
  let nextId = 0
  const navigation = createFleetNavigation()

  function members(ownerId: string): Array<[string, Ship]> {
    return [...options.players].filter(([, ship]) => ship.fleetId === ownerId && ship.minionLevel > 0)
  }

  function hire(ownerId: string): HireResult {
    const owner = options.players.get(ownerId)
    if (!owner || owner.health <= 0 || owner.minionLevel > 0 || owner.fleetId !== ownerId) {
      return { ok: false, reason: 'unavailable' }
    }
    const lastStage = options.stages.at(-1)
    if (!lastStage) throw new Error('Missing final ship stage')
    if (owner.stage !== options.stages.length - 1 || owner.gold < lastStage.goldRequired) {
      return { ok: false, reason: 'stage_required' }
    }
    if (owner.gold - lastStage.goldRequired < options.price) return { ok: false, reason: 'insufficient_gold' }
    const currentMembers = members(ownerId)
    if (currentMembers.length >= MAX_MINIONS) return { ok: false, reason: 'fleet_full' }

    const stage = getShipStage(0, options.stages)
    const ship = options.createShip()
    ship.name = randomMinionName(options.random)
    ship.fleetId = ownerId
    ship.minionLevel = 1
    ship.angle = owner.angle
    ship.gold = 0
    ship.stage = stage.index
    ship.scale = stage.scale
    ship.maxHealth = stage.maxHealth
    ship.health = stage.maxHealth
    ship.burning = false
    ship.frozen = false
    ship.weaponId = owner.weaponId
    const position = findFleetSpawn(
      owner, ship, currentMembers.length, options.players.values(), options.chests(),
      options.worldHalfSize, options.obstacles(),
    )
    if (!position) return { ok: false, reason: 'no_space' }
    ship.x = position.x
    ship.z = position.z
    let id: string
    do {
      id = `minion:${nextId++}`
    } while (options.players.get(id))
    options.players.set(id, ship)
    owner.gold -= options.price
    options.onSpawn(id)
    return { ok: true, minionId: id }
  }

  function movement(id: string, now: number): MovementInput {
    const ship = options.players.get(id)
    const owner = ship && options.players.get(ship.fleetId)
    if (!ship || !owner || ship.minionLevel === 0 || owner.health <= 0) return { forward: 0, turn: 0 }
    const index = Math.max(0, members(ship.fleetId).findIndex(([memberId]) => memberId === id))
    const obstacles = options.obstacles()
    return navigation.update(id, ship, owner, index, now, obstacles,
      options.worldHalfSize - 2 * ship.scale, () => {
        const position = findFleetSpawn(
          owner, ship, index, options.players.values(), options.chests(), options.worldHalfSize, obstacles,
        )
        if (!position) return false
        const previous = { x: ship.x, z: ship.z }
        ship.x = position.x
        ship.z = position.z
        options.onTeleport?.(id, ship.fleetId, previous, position)
        return true
      })
  }

  return { hire, members, movement, remove: (id: string) => { navigation.remove(id) } }
}