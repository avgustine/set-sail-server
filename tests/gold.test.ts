import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectGold, createGoldDrops, findGoldSpawn, getDeathGoldDropCount, grantGold,
} from '../src/game/world-rewards/gold.ts'
import { getShipStage } from '../src/game/ship/stages.ts'
import { loadGameConfig } from '../src/game-config.ts'
import { isPointInsideRoundedWorld } from '../src/game/world-boundary.ts'

const stages = loadGameConfig(undefined, null).ships.sailShip.stages

function player(x: number, z: number, gold = 0) {
  const stage = getShipStage(gold, stages)
  return { x, z, angle: 0, gold, health: stage.maxHealth, maxHealth: stage.maxHealth, stage: stage.index, scale: stage.scale }
}

test('default stage thresholds select the requested speeds', () => {
  for (const [gold, index, speed] of [
    [0, 0, 11], [24, 0, 11], [25, 1, 10], [49, 1, 10], [50, 2, 9],
  ]) {
    const stage = getShipStage(gold, stages)
    assert.equal(stage.index, index)
    assert.equal(stage.speed, speed)
  }
})

test('death gold drops guarantee four coins, then drop half the carried amount rounded up', () => {
  for (const [gold, expected] of [[0, 4], [3, 4], [8, 4], [9, 5], [50, 25], [101, 51]]) {
    assert.equal(getDeathGoldDropCount(gold), expected)
  }
  assert.throws(() => getDeathGoldDropCount(-1), /non-negative safe integer/)
  assert.throws(() => getDeathGoldDropCount(1.5), /non-negative safe integer/)
})

test('one nearest player collects each coin, with stable tie-breaking', () => {
  const coins = new Map([['near', { x: 0, z: 0 }], ['far', { x: 50, z: 50 }]])
  const players = new Map([
    ['z', player(1, 0)],
    ['a', player(-1, 0, 3)],
    ['closer', player(0.5, 0, 1)],
  ])
  collectGold(coins, players, 120, stages, [])
  assert.equal(players.get('closer')?.gold, 2)
  assert.equal(players.get('a')?.gold, 3)
  assert.equal(coins.has('near'), false)
  assert.equal(coins.has('far'), true)

  players.delete('closer')
  coins.set('tie', { x: 0, z: 0 })
  collectGold(coins, players, 120, stages, [])
  assert.equal(players.get('a')?.gold, 4)
  assert.equal(players.get('z')?.gold, 0)
})

test('spawning avoids all players and reports when no location can be found', () => {
  const values = [0.5, 0.5, 0.75, 0.75]
  const position = findGoldSpawn([{ x: 0, z: 0 }], 120, () => values.shift() ?? 0.75)
  assert.deepEqual(position, { x: 59, z: 59 })
  assert.equal(findGoldSpawn([{ x: 0, z: 0 }], 120, () => 0.5), undefined)
  assert.deepEqual(findGoldSpawn([], 20, () => 1, [], 0), { x: 18, z: 18 })
})

test('gold and scattered drops stay inside rounded world corners', () => {
  // Arrange
  const invalidCornerSpawn = findGoldSpawn([], 20, () => 1, [], 20)
  const drops = createGoldDrops(19, 19, 20, 4, 4, () => 0.5, [], 20)

  // Act
  const validSpawn = findGoldSpawn([], 20, () => 0.75, [], 20)

  // Assert
  assert.equal(invalidCornerSpawn, undefined)
  assert.ok(validSpawn)
  assert.equal(isPointInsideRoundedWorld(validSpawn.x, validSpawn.z, 20, 20, 0.55), true)
  assert.ok(drops.every((drop) =>
    isPointInsideRoundedWorld(drop.startX, drop.startZ, 20, 20, 0.55) &&
    isPointInsideRoundedWorld(drop.endX, drop.endZ, 20, 20, 0.55)))
})

test('only players within collection radius can collect gold', () => {
  const coins = new Map([['coin', { x: 0, z: 0 }]])
  const ship = player(1.751, 0)
  const players = new Map([['player', ship]])
  collectGold(coins, players, 120, stages, [])
  assert.equal(ship.gold, 0)
  assert.equal(coins.size, 1)
  ship.x = 1.75
  collectGold(coins, players, 120, stages, [])
  assert.equal(ship.gold, 1)
  assert.equal(coins.size, 0)
})

test('growth restores health only at thresholds, expands collection and respects the world edge', () => {
  const ship = player(118, 0, 24)
  ship.health = 25
  const coins = new Map([['first', { x: 118, z: 0 }]])
  const players = new Map([['player', ship]])
  collectGold(coins, players, 120, stages, [])
  assert.deepEqual([ship.gold, ship.stage, ship.scale, ship.health, ship.maxHealth], [25, 1, 1.3, 200, 200])
  assert.equal(ship.x, 118)

  ship.health = 150
  coins.set('second', { x: ship.x - 2.1, z: 0 })
  collectGold(coins, players, 120, stages, [])
  assert.equal(ship.gold, 26)
  assert.equal(ship.health, 150)
  ship.gold = 49
  coins.set('third', { x: ship.x, z: 0 })
  collectGold(coins, players, 120, stages, [])
  assert.deepEqual([ship.gold, ship.stage, ship.scale, ship.health, ship.maxHealth], [50, 2, 1.6, 300, 300])
  assert.equal(ship.x, 118)
})

test('gold grants apply growth atomically and do not heal without a stage change', () => {
  const ship = player(0, 0)
  ship.health = 20
  assert.equal(grantGold(ship, 25, [], 120, stages, []), true)
  assert.deepEqual([ship.gold, ship.stage, ship.health], [25, 1, 200])
  ship.health = 50
  assert.equal(grantGold(ship, 1, [], 120, stages, []), true)
  assert.deepEqual([ship.gold, ship.stage, ship.health], [26, 1, 50])
  assert.equal(grantGold(ship, 25, [], 120, stages, []), true)
  assert.deepEqual([ship.gold, ship.stage, ship.health], [51, 2, 300])

  const blocked = player(0, 0)
  const initial = { ...blocked }
  assert.equal(grantGold(blocked, 25, [], 3, stages, [{ x: 0, z: 0 }]), false)
  assert.deepEqual(blocked, initial)
})
