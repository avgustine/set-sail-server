import assert from 'node:assert/strict'
import test from 'node:test'
import { createDiamondSystem } from '../src/game/world-rewards/diamonds.ts'
import { isPointInsideRoundedWorld } from '../src/game/world-boundary.ts'

interface TestCollector {
  x: number
  z: number
  fleetId: string
  minionLevel: number
  health: number
  diamonds: number
}

function diamondMap(): Map<string, { x: number, z: number }> {
  return new Map()
}

test('diamonds do not spawn or remain when the fleet is incomplete', () => {
  // Arrange
  const diamonds = diamondMap()
  const players = new Map<string, TestCollector>([
    ['owner', { x: 0, z: 0, fleetId: 'owner', minionLevel: 0, health: 100, diamonds: 0 }],
  ])
  let eligible = false
  const system = createDiamondSystem({
    diamonds, count: 10, respawnSeconds: 10, worldHalfSize: 120,
    players: () => players, chests: () => [], circles: () => [],
    createDiamond: () => ({ x: 0, z: 0 }), isEligibleOwner: () => eligible,
  })

  // Act
  system.update(0)
  eligible = true
  system.update(100)

  // Assert
  assert.equal(diamonds.size, 10)
  eligible = false
  system.update(200)
  assert.equal(diamonds.size, 0)
})

test('collecting a diamond adds it to the owner and schedules a safe respawn', () => {
  // Arrange
  const diamonds = diamondMap()
  diamonds.set('diamond', { x: 0, z: 0 })
  const players = new Map<string, TestCollector>([
    ['owner', { x: 30, z: 0, fleetId: 'owner', minionLevel: 0, health: 100, diamonds: 0 }],
    ['minion', { x: 0, z: 0, fleetId: 'owner', minionLevel: 1, health: 100, diamonds: 0 }],
  ])
  const system = createDiamondSystem({
    diamonds, count: 1, respawnSeconds: 10, worldHalfSize: 120,
    players: () => players, chests: () => [], circles: () => [],
    createDiamond: () => ({ x: 50, z: 50 }), isEligibleOwner: () => true,
  })

  // Act
  const collected = system.collect(1000)

  // Assert
  assert.deepEqual(collected, ['diamond'])
  assert.equal(players.get('owner')?.diamonds, 1)
  assert.equal(players.get('minion')?.diamonds, 0)
  assert.equal(diamonds.size, 0)
  system.update(10999)
  assert.equal(diamonds.size, 0)
  system.update(11000)
  assert.equal(diamonds.size, 1)
})

test('diamond collection is unavailable when only the minion is the eligible collector', () => {
  // Arrange
  const diamonds = diamondMap()
  diamonds.set('diamond', { x: 0, z: 0 })
  const players = new Map<string, TestCollector>([
    ['owner', { x: 30, z: 0, fleetId: 'owner', minionLevel: 0, health: 100, diamonds: 0 }],
    ['minion', { x: 0, z: 0, fleetId: 'owner', minionLevel: 1, health: 100, diamonds: 0 }],
  ])
  const system = createDiamondSystem({
    diamonds, count: 1, respawnSeconds: 10, worldHalfSize: 120,
    players: () => players, chests: () => [], circles: () => [],
    createDiamond: () => ({ x: 50, z: 50 }), isEligibleOwner: () => false,
  })

  // Act
  const collected = system.collect(1000)

  // Assert
  assert.deepEqual(collected, [])
  assert.equal(players.get('owner')?.diamonds, 0)
  assert.equal(diamonds.size, 1)
})

test('diamond spawns retry when random coordinates fall beyond a rounded corner', () => {
  // Arrange
  const diamonds = diamondMap()
  const players = new Map<string, TestCollector>([
    ['owner', { x: 0, z: 0, fleetId: 'owner', minionLevel: 0, health: 100, diamonds: 0 }],
  ])
  let value = 1
  const system = createDiamondSystem({
    diamonds, count: 1, respawnSeconds: 10, worldHalfSize: 20, cornerRadiusPercent: 20,
    players: () => players, chests: () => [], circles: () => [],
    createDiamond: () => ({ x: 0, z: 0 }), isEligibleOwner: () => true, random: () => value,
  })

  // Act
  system.update(0)
  const rejectedCorner = diamonds.size
  value = 0.75
  system.update(1000)
  const diamond = diamonds.values().next().value

  // Assert
  assert.equal(rejectedCorner, 0)
  assert.ok(diamond)
  assert.equal(isPointInsideRoundedWorld(diamond.x, diamond.z, 20, 20, 1.5), true)
})
