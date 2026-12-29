import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clampShipPosition, getWindVelocity, readMovement, targetHeading, updateSpeed,
} from '../src/game/ship/movement.ts'
import { loadGameConfig } from '../src/game-config.ts'
import { isPointInsideRoundedWorld } from '../src/game/world-boundary.ts'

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

test('ship position stays inside the world at every scale', () => {
  const ship = { x: -120, z: 117, scale: 1 }
  clampShipPosition(ship, 120)
  assert.equal(isPointInsideRoundedWorld(ship.x, ship.z, 120, 20), true)
  ship.scale = 1.6
  clampShipPosition(ship, 120)
  assert.equal(isPointInsideRoundedWorld(ship.x, ship.z, 120, 20), true)
  clampShipPosition(ship, 20)
  assert.equal(isPointInsideRoundedWorld(ship.x, ship.z, 20, 20), true)
})

test('ship speed accelerates, coasts to a stop and brakes before reversing', () => {
  let speed = updateSpeed(0, 1, 10, 5, 4, 1)
  assert.equal(speed, 5)
  speed = updateSpeed(speed, 0, 10, 5, 4, 0.5)
  assert.equal(speed, 3)
  speed = updateSpeed(speed, -1, 10, 5, 4, 1)
  assert.equal(speed, 0)
  speed = updateSpeed(speed, -1, 10, 5, 4, 1)
  assert.equal(speed, -5)
  assert.equal(updateSpeed(-5, 0, 0, 5, 4, 2), 0)
})

test('wind velocity follows compass direction and ship response', () => {
  assert.deepEqual(getWindVelocity('n', 10, 1), { x: 0, z: -2 })
  assert.deepEqual(getWindVelocity('e', 10, 0.5), { x: 1, z: 0 })
  assert.deepEqual(getWindVelocity('calm', 0, 1), { x: 0, z: 0 })
  assert.throws(() => getWindVelocity('invalid', 1, 1), /Unknown wind direction/)
})

test('larger stages accelerate and turn more slowly', () => {
  const [small, , large] = loadGameConfig(undefined, null).ships.sailShip.stages
  assert.ok(small && large)
  assert.ok(updateSpeed(0, 1, small.speed, small.acceleration, small.deceleration, 1) >
    updateSpeed(0, 1, large.speed, large.acceleration, large.deceleration, 1))
  assert.ok(updateSpeed(8, 0, small.speed, small.acceleration, small.deceleration, 1) <
    updateSpeed(8, 0, large.speed, large.acceleration, large.deceleration, 1))
  assert.ok(targetHeading(0, { forward: 0, turn: 1 }, small.turnSpeed, 0.25) >
    targetHeading(0, { forward: 0, turn: 1 }, large.turnSpeed, 0.25))
  const angle = targetHeading(Math.PI - 0.1, { forward: 0, turn: 0, aimAngle: -Math.PI + 0.1 }, 1, 0.05)
  assert.ok(angle > Math.PI - 0.1)
})
