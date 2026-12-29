import assert from 'node:assert/strict'
import test from 'node:test'
import { createChestSystem } from '../src/game/world-rewards/chests.ts'
import { collectGold, createGoldDrops, updateGoldDrops } from '../src/game/world-rewards/gold.ts'
import { loadGameConfig } from '../src/game-config.ts'
import { isPointInsideRoundedWorld } from '../src/game/world-boundary.ts'

const stages = loadGameConfig(undefined, null).ships.sailShip.stages

test('configured chest count, including zero, controls initial spawns', () => {
  const empty = new Map<string, { x: number, z: number, hits: number }>()
  const disabled = createChestSystem(empty, () => [], 0, 0, 120, () => ({ x: 0, z: 0, hits: 0 }), () => {})
  disabled.update(0)
  assert.equal(empty.size, 0)

  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const values = [0.2, 0.2, 0.5, 0.5, 0.8, 0.8]
  const system = createChestSystem(
    chests, () => [], 3, 0, 120, () => ({ x: 0, z: 0, hits: 0 }), () => {},
    () => values.shift() ?? 0.2,
  )
  system.update(0)
  assert.equal(chests.size, 3)
})

test('a chest drops gold after five hits and respawns after the configured delay', () => {
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const players = new Map<string, { x: number, z: number }>()
  const drops: { x: number, z: number }[] = []
  const system = createChestSystem(
    chests, () => players.values(), 1, 2, 120,
    () => ({ x: 0, z: 0, hits: 0 }), (x, z) => drops.push({ x, z }), () => 0.8,
  )
  system.update(0)
  const chest = chests.get('0')
  assert.ok(chest)
  for (let i = 0; i < 4; i++) system.hit('0', 100)
  assert.equal(chest.hits, 4)
  assert.equal(drops.length, 0)
  system.hit('0', 100)
  assert.equal(chests.size, 0)
  assert.deepEqual(drops, [{ x: chest.x, z: chest.z }])
  system.update(2099)
  assert.equal(chests.size, 0)
  system.update(2100)
  assert.equal(chests.size, 1)
  assert.equal(chests.get('1')?.hits, 0)
})

test('blocked chest spawns are logged and retried using current player positions', (t) => {
  const errors: string[] = []
  t.mock.method(console, 'error', (message: string) => { errors.push(message) })
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const players = [{ x: 0, z: 0 }]
  const system = createChestSystem(
    chests, () => players, 1, 1, 20,
    () => ({ x: 0, z: 0, hits: 0 }), () => {}, () => 0.5,
  )
  system.update(0)
  assert.equal(chests.size, 0)
  assert.equal(errors.length, 1)
  players[0].x = 15
  system.update(999)
  assert.equal(chests.size, 0)
  system.update(1000)
  assert.equal(chests.size, 1)
})

test('a chest can spawn away from a player on the smallest configured map', () => {
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const players = [{ x: 0, z: 0 }]
  const system = createChestSystem(
    chests, () => players, 1, 1, 10,
    () => ({ x: 0, z: 0, hits: 0 }), () => {}, () => 0.99,
  )
  system.update(0)
  const chest = chests.get('0')
  assert.ok(chest)
  assert.ok(Math.hypot(chest.x, chest.z) >= 7)
})

test('chest spawns retry when random coordinates fall beyond a rounded corner', (t) => {
  // Arrange
  t.mock.method(console, 'error', () => { })
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  let value = 1
  const system = createChestSystem(
    chests, () => [], 1, 1, 20, () => ({ x: 0, z: 0, hits: 0 }), () => { }, () => value, [], 20,
  )

  // Act
  system.update(0)
  const rejectedCorner = chests.size
  value = 0.75
  system.update(1000)
  const chest = chests.get('0')

  // Assert
  assert.equal(rejectedCorner, 0)
  assert.ok(chest)
  assert.equal(isPointInsideRoundedWorld(
    chest.x, chest.z, 20, 20, Math.hypot(0.9, 0.7),
  ), true)
})

test('dropped coins scatter within map bounds and cannot be collected during scatter', () => {
  const drops = createGoldDrops(19, 0, 20, 10, 10, () => 0.5)
  assert.equal(drops.length, 10)
  const coins = new Map(drops.map((drop, i) => [String(i), { x: drop.startX, z: drop.startZ }]))
  const scattering = new Map(drops.map((drop, i) => [String(i), drop]))
  const player = { x: 19, z: 0, angle: 0, gold: 0, health: 100, maxHealth: 100, stage: 0, scale: 1 }
  const players = new Map([['player', player]])
  updateGoldDrops(coins, scattering, 0.3)
  assert.deepEqual(collectGold(coins, players, 20, stages, [], scattering), [])
  assert.equal(player.gold, 0)
  updateGoldDrops(coins, scattering, 0.3)
  assert.equal(scattering.size, 0)
  for (const coin of coins.values()) {
    assert.ok(Math.abs(coin.x) <= 19.45 && Math.abs(coin.z) <= 19.45)
  }
  player.x = drops[0].endX
  player.z = drops[0].endZ
  assert.ok(collectGold(coins, players, 20, stages, [], scattering).length > 0)
})

test('chest reward selects an inclusive number of coins', () => {
  assert.equal(createGoldDrops(0, 0, 120, 0, 3, () => 0).length, 0)
  assert.equal(createGoldDrops(0, 0, 120, 0, 3, () => 0.999).length, 3)
  assert.equal(createGoldDrops(0, 0, 120, 2, 4, () => 0.5).length, 3)
  assert.equal(createGoldDrops(0, 0, 120, 7, 7, () => 0.5).length, 7)
})
