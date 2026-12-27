import assert from 'node:assert/strict'
import test from 'node:test'
import { moveShip, readMovement } from '../src/game/ship/movement.ts'

test('movement validates input and rejects invalid angles and speeds', () => {
  assert.deepEqual(readMovement({ forward: 1, turn: -1 }), { forward: 1, turn: -1 })
  assert.deepEqual(readMovement({ forward: 0, turn: 0, aimAngle: Math.PI }), {
    forward: 0, turn: 0, aimAngle: Math.PI,
  })
  for (const value of [
    null, {}, { forward: 2, turn: 0 }, { forward: 0, turn: 0.5 },
    { forward: 0, turn: 0, aimAngle: Infinity },
    { forward: 0, turn: 0, aimAngle: Math.PI + 1 },
  ]) {
    assert.equal(readMovement(value), undefined)
  }
})

test('ship movement follows input and stays inside the world', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1 }
  moveShip(ship, { forward: 1, turn: 0 }, 1, 120, 11)
  assert.equal(ship.z, -11)
  moveShip(ship, { forward: 0, turn: 1 }, 0.25, 120, 11)
  assert.ok(Math.abs(ship.angle - 0.6) < 1e-10)
  moveShip(ship, { forward: 1, turn: 0, aimAngle: Math.PI / 2 }, 1, 120, 11)
  assert.ok(Math.abs(ship.x + 11) < 1e-10)
  ship.x = -117
  moveShip(ship, { forward: 1, turn: 0, aimAngle: Math.PI / 2 }, 1, 120, 11)
  assert.equal(ship.x, -118)
  ship.z = 117
  moveShip(ship, { forward: -1, turn: 0, aimAngle: 0 }, 1, 120, 11)
  assert.equal(ship.z, 118)
  ship.scale = 1.6
  moveShip(ship, { forward: 0, turn: 0 }, 0, 120, 11)
  assert.equal(ship.z, 116.8)
  moveShip(ship, { forward: 0, turn: 0 }, 0, 20, 11)
  assert.equal(ship.z, 16.8)
})

test('movement uses configured speed in both directions', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1 }
  moveShip(ship, { forward: 1, turn: 0 }, 1, 120, 10)
  assert.equal(ship.z, -10)
  moveShip(ship, { forward: -1, turn: 0 }, 1, 120, 9)
  assert.equal(ship.z, -1)
  moveShip(ship, { forward: 1, turn: 0 }, 1, 120, 0)
  assert.equal(ship.z, -1)
})
