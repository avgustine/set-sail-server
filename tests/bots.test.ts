import assert from 'node:assert/strict'
import test from 'node:test'
import { botMovement, findBotSpawn, randomBotName } from '../src/game/bots.ts'
import { isShipPositionFree } from '../src/game/ship/collision/geometry.ts'
import { hasTargetAhead } from '../src/game/weapons/combat.ts'

test('bot names are selected from the configured list and end with a robot', () => {
  assert.equal(randomBotName(['Zeus', 'Hades'], () => 0), 'Zeus 🤖')
  assert.equal(randomBotName(['Zeus', 'Hades'], () => 0.99), 'Hades 🤖')
  assert.throws(() => randomBotName([], () => 0), /empty list/)
})

test('bot spawns sample the entire map and reject occupied positions', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1 }
  const chest = { x: 0, z: 0 }
  const values = [0.5, 0.5, 0.25, 0.75]
  const position = findBotSpawn(ship, [], [chest], 120, () => {
    const value = values.shift()
    assert.notEqual(value, undefined)
    return value
  }, [], 0)
  assert.deepEqual(position, { x: -59, z: 59 })
  assert.equal(values.length, 0)
  assert.ok(isShipPositionFree({ ...ship, ...position }, [], [chest], 120, [], 0))
  assert.deepEqual(findBotSpawn(ship, [], [], 120, () => 0, [], 0), { x: -118, z: 118 })
  assert.deepEqual(findBotSpawn(ship, [], [], 120, () => 0.999, [], 0), { x: 117.764, z: 117.764 })

  const shipValues = [0.5, 0.5, 0.75, 0.25]
  const awayFromPlayer = findBotSpawn(ship, [ship], [], 120, () => {
    const value = shipValues.shift()
    assert.notEqual(value, undefined)
    return value
  }, [], 0)
  assert.deepEqual(awayFromPlayer, { x: 59, z: -59 })
  assert.ok(isShipPositionFree({ ...ship, ...awayFromPlayer }, [ship], [], 120, [], 0))
})

test('bot spawns fall back to a free position when random attempts are blocked', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1 }
  const chest = { x: 0, z: 0 }
  const position = findBotSpawn(ship, [], [chest], 120, () => 0.5)
  assert.ok(position)
  assert.ok(isShipPositionFree({ ...ship, ...position }, [], [chest], 120))
})

test('bots steer toward the nearest coin or chest and stop without targets', () => {
  const ship = { x: 0, z: 0 }
  const coins = [{ x: 10, z: 0 }]
  const chests = [{ x: 0, z: -5, hits: 0 }]
  assert.deepEqual(botMovement(ship, coins, chests), { forward: 1, turn: 0, aimAngle: 0 })
  assert.deepEqual(botMovement(ship, coins, []), { forward: 1, turn: 0, aimAngle: -Math.PI / 2 })
  assert.deepEqual(botMovement(ship, [], []), { forward: 0, turn: 0 })
})

test('bots fire only at live ships or chests in front and within projectile range', () => {
  const bot = { x: 0, z: 0, angle: 0, health: 100, gold: 0, scale: 1, weaponId: 'cannon' }
  const other = { ...bot, z: -20 }
  const players = new Map([['bot', bot], ['other', other]])
  assert.equal(hasTargetAhead('bot', bot, players, []), true)
  other.z = 20
  assert.equal(hasTargetAhead('bot', bot, players, []), false)
  other.z = -20
  other.x = 10
  assert.equal(hasTargetAhead('bot', bot, players, []), false)
  other.x = 0
  other.z = -100
  assert.equal(hasTargetAhead('bot', bot, players, []), false)
  other.z = -20
  other.health = 0
  assert.equal(hasTargetAhead('bot', bot, players, []), false)
  assert.equal(hasTargetAhead('bot', bot, players, [{ x: 0, z: -20, hits: 0 }]), true)
  assert.equal(hasTargetAhead('bot', bot, players, [{ x: 0, z: 20, hits: 0 }]), false)
})
