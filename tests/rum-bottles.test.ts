import assert from 'node:assert/strict'
import test from 'node:test'
import { createRumBottleSystem } from '../src/game/world-rewards/rum-bottles.ts'

interface TestShip {
  x: number
  z: number
  health: number
  maxHealth: number
  minionLevel: number
}

function setup(ships: Map<string, TestShip>, count = 1) {
  const bottles = new Map<string, { x: number, z: number }>()
  const system = createRumBottleSystem({
    bottles,
    count,
    restoreHP: 25,
    respawnAfterSeconds: 10,
    worldHalfSize: 100,
    players: () => ships,
    chests: () => [],
    circles: () => [],
    createBottle: () => ({ x: 0, z: 0 }),
    random: () => 0.8,
  })
  system.update(0)
  return { bottles, system }
}

test('rum bottles heal any damaged ship up to max health and ignore ships at full health', () => {
  for (const [id, minionLevel] of [['human', 0], ['bot', 0], ['minion', 1]] as const) {
    const ship: TestShip = { x: 0, z: 0, health: 190, maxHealth: 200, minionLevel }
    const ships = new Map([[id, ship]])
    const { bottles, system } = setup(ships)
    const bottle = [...bottles.values()][0]!
    ship.x = bottle.x
    ship.z = bottle.z

    assert.deepEqual(system.collect(1000), ['0'])
    assert.equal(ship.health, 200)
    assert.equal(bottles.size, 0)
  }

  const fullHealthShip: TestShip = { x: 0, z: 0, health: 200, maxHealth: 200, minionLevel: 0 }
  const { bottles, system } = setup(new Map([['full', fullHealthShip]]))
  const bottle = [...bottles.values()][0]!
  fullHealthShip.x = bottle.x
  fullHealthShip.z = bottle.z
  assert.deepEqual(system.collect(1000), [])
  assert.equal(bottles.size, 1)
})

test('a collected bottle respawns after the configured delay without exceeding the world count', () => {
  const ship: TestShip = { x: 0, z: 0, health: 100, maxHealth: 200, minionLevel: 0 }
  const ships = new Map([['ship', ship]])
  const { bottles, system } = setup(ships)
  const bottle = [...bottles.values()][0]!
  ship.x = bottle.x
  ship.z = bottle.z
  assert.deepEqual(system.collect(1000), ['0'])
  ship.x = ship.z = 0

  system.update(10999)
  assert.equal(bottles.size, 0)
  system.update(11000)
  assert.equal(bottles.size, 1)
  system.update(12000)
  assert.equal(bottles.size, 1)
})
