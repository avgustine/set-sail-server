import assert from 'node:assert/strict'
import test from 'node:test'
import { loadGameConfig } from '../src/game-config.ts'
import { createFleetSystem, type FleetShip } from '../src/game/fleet/fleet.ts'
import { createFleetNavigation, findFleetWaypoint } from '../src/game/fleet/navigation.ts'
import { segmentCircleIntersectionTime } from '../src/game/ship/collision/geometry.ts'
import { collectGold } from '../src/game/world-rewards/gold.ts'
import { createCombat, type Projectile } from '../src/game/weapons/combat.ts'

function makeShip(overrides: Partial<FleetShip> = {}): FleetShip {
  return {
    name: 'Owner', x: 0, z: 0, angle: 0, scale: 1.6, fleetId: 'owner', minionLevel: 0,
    gold: 100, health: 300, maxHealth: 300, stage: 2, burning: false, frozen: false,
    weaponId: 'cannon', ...overrides,
  }
}

function setup(owner = makeShip(), worldHalfSize = 120) {
  const players = new Map<string, FleetShip>([['owner', owner]])
  const spawned: string[] = []
  const fleet = createFleetSystem({
    players, createShip: () => makeShip(), stages: loadGameConfig(undefined, null).ships.sailShip.stages,
    price: 50, worldHalfSize, chests: () => [], obstacles: () => [],
    onSpawn: (id) => { spawned.push(id) }, random: () => 0,
  })
  return { players, owner, spawned, fleet }
}

test('hiring creates a first-stage minion behind its owner and retains the stage threshold', () => {
  // Arrange
  const { players, owner, spawned, fleet } = setup()

  // Act
  const result = fleet.hire('owner')
  const minion = result.ok ? players.get(result.minionId) : undefined

  // Assert
  assert.equal(result.ok, true)
  assert.ok(minion)
  assert.equal(owner.gold, 50)
  assert.deepEqual([minion.fleetId, minion.minionLevel, minion.stage, minion.scale, minion.health],
    ['owner', 1, 0, 1, 100])
  assert.equal(minion.name, 'One-Legged Willy')
  assert.ok(minion.z > owner.z)
  assert.deepEqual(spawned, result.ok ? [result.minionId] : [])
})

test('hiring rejects missing stage, insufficient balance, full fleet and blocked spawns without charging', () => {
  // Arrange
  const lowStage = setup(makeShip({ stage: 1, gold: 150 }))
  const poor = setup(makeShip({ gold: 99 }))
  const full = setup(makeShip({ gold: 400 }))
  const blocked = setup(makeShip({ gold: 100 }), 1)

  // Act
  const noStage = lowStage.fleet.hire('owner')
  const noGold = poor.fleet.hire('owner')
  const hired = Array.from({ length: 5 }, () => full.fleet.hire('owner'))
  const tooMany = full.fleet.hire('owner')
  const noSpace = blocked.fleet.hire('owner')

  // Assert
  assert.deepEqual(noStage, { ok: false, reason: 'stage_required' })
  assert.equal(lowStage.owner.gold, 150)
  assert.deepEqual(noGold, { ok: false, reason: 'insufficient_gold' })
  assert.equal(poor.owner.gold, 99)
  assert.ok(hired.every((result) => result.ok))
  assert.deepEqual(tooMany, { ok: false, reason: 'fleet_full' })
  assert.equal(full.owner.gold, 150)
  assert.equal(full.fleet.members('owner').length, 5)
  assert.deepEqual(noSpace, { ok: false, reason: 'no_space' })
  assert.equal(blocked.owner.gold, 100)
  assert.equal(blocked.players.size, 1)
})

test('followers choose a clear waypoint around an island', () => {
  // Arrange
  const start = { x: -20, z: 0 }
  const target = { x: 20, z: 0 }
  const obstacles = [{ x: 0, z: 0, radius: 5 }]

  // Act
  const waypoint = findFleetWaypoint(start, target, obstacles, 100, 3)
  const directHit = segmentCircleIntersectionTime(start, target, obstacles[0]!, 3)
  const waypointHit = waypoint && segmentCircleIntersectionTime(start, waypoint, obstacles[0]!, 3)

  // Assert
  assert.notEqual(directHit, undefined)
  assert.ok(waypoint)
  assert.notDeepEqual(waypoint, target)
  assert.equal(waypointHit, undefined)
})

test('a distant follower teleports only after five uninterrupted seconds and retries on failure', () => {
  // Arrange
  const navigation = createFleetNavigation()
  const owner = makeShip({ x: 0, z: 0 })
  const minion = makeShip({ x: 80, z: 0, minionLevel: 1, scale: 1, stage: 0 })
  const attempts: number[] = []
  let succeeds = false
  const teleport = () => { attempts.push(attempts.length); return succeeds }

  // Act
  navigation.update('minion', minion, owner, 0, 1000, [], 120, teleport)
  navigation.update('minion', minion, owner, 0, 5999, [], 120, teleport)
  const beforeDeadline = attempts.length
  navigation.update('minion', minion, owner, 0, 6000, [], 120, teleport)
  succeeds = true
  const afterTeleport = navigation.update('minion', minion, owner, 0, 6001, [], 120, teleport)

  // Assert
  assert.equal(beforeDeadline, 0)
  assert.equal(attempts.length, 2)
  assert.deepEqual(afterTeleport, { forward: 0, turn: 0 })
})

test('returning within range resets the follower teleport timer', () => {
  // Arrange
  const navigation = createFleetNavigation()
  const owner = makeShip()
  const minion = makeShip({ x: 80, minionLevel: 1, scale: 1, stage: 0 })
  const attempts: number[] = []
  const teleport = () => { attempts.push(1); return true }

  // Act
  navigation.update('minion', minion, owner, 0, 1000, [], 120, teleport)
  minion.x = 50
  navigation.update('minion', minion, owner, 0, 5000, [], 120, teleport)
  minion.x = 80
  navigation.update('minion', minion, owner, 0, 6000, [], 120, teleport)
  navigation.update('minion', minion, owner, 0, 10999, [], 120, teleport)
  const beforeDeadline = attempts.length
  navigation.update('minion', minion, owner, 0, 11000, [], 120, teleport)

  // Assert
  assert.equal(beforeDeadline, 0)
  assert.equal(attempts.length, 1)
})

test('a minion collects gold for its owner without growing', () => {
  // Arrange
  const stages = loadGameConfig(undefined, null).ships.sailShip.stages
  const owner = makeShip({ x: 30, gold: 50 })
  const minion = makeShip({ x: 0, minionLevel: 1, gold: 0, stage: 0, scale: 1, health: 100, maxHealth: 100 })
  const players = new Map([['owner', owner], ['minion', minion]])
  const coins = new Map([['coin', { x: 0, z: 0 }]])

  // Act
  const collected = collectGold(coins, players, 120, stages, [], undefined, [],
    (id) => id === 'minion' ? owner : players.get(id))

  // Assert
  assert.deepEqual(collected, ['coin'])
  assert.equal(owner.gold, 51)
  assert.equal(minion.gold, 0)
  assert.equal(minion.stage, 0)
})

test('a basic minion fires one cannonball even when its class has multiple stage-one cannons', () => {
  // Arrange
  const stages = loadGameConfig(undefined, null).ships.sailShip.stages.map((stage, index) =>
    index === 0 ? { ...stage, cannons: 3 } : stage)
  const minion = makeShip({ minionLevel: 1, gold: 0, stage: 0, scale: 1 })
  const players = new Map([['minion', minion]])
  const projectiles = new Map<string, Projectile>()
  const combat = createCombat(players, projectiles,
    () => ({ ownerId: '', weaponId: '', x: 0, z: 0, angle: 0 }),
    () => {}, 120, new Map(), () => {}, stages)

  // Act
  const result = combat.fire('minion', 0)

  // Assert
  assert.equal(result, 'fired')
  assert.equal(projectiles.size, 1)
})

test('followers can route around a polygon island using successive clear waypoints', () => {
  // Arrange
  const start = { x: -20, z: 0 }
  const target = { x: 20, z: 0 }
  const obstacle = { x: 0, z: 0, radius: Math.hypot(5, 5), points: [
    { x: -5, z: -5 }, { x: 5, z: -5 }, { x: 5, z: 5 }, { x: -5, z: 5 },
  ] }
  const waypoints = [start]

  // Act
  for (let index = 0; index < 20; index++) {
    const waypoint = findFleetWaypoint(waypoints.at(-1)!, target, [obstacle], 100, 3)
    if (!waypoint || Math.hypot(waypoint.x - waypoints.at(-1)!.x, waypoint.z - waypoints.at(-1)!.z) < 1e-8) break
    waypoints.push(waypoint)
    if (waypoint.x === target.x && waypoint.z === target.z) break
  }

  // Assert
  assert.deepEqual(waypoints.at(-1), target)
  assert.ok(waypoints.length > 2)
  assert.ok(waypoints.slice(1).every((point, index) =>
    segmentCircleIntersectionTime(waypoints[index]!, point, obstacle, 3) === undefined))
})