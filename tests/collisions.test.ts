import assert from 'node:assert/strict'
import test from 'node:test'
import { isShipPositionFree } from '../src/game/ship/collision/geometry.ts'
import { moveShips as moveShipsWithInertia } from '../src/game/ship/collision/motion.ts'
import type { MotionCommand, MovementInput } from '../src/game/ship/movement.ts'
import { clampShipPosition } from '../src/game/ship/movement.ts'
import { findFreePosition } from '../src/game/ship/collision/position.ts'
import { aimShip } from '../src/game/ship/collision/rotation.ts'
import { loadGameConfig } from '../src/game-config.ts'
import { collectGold } from '../src/game/world-rewards/gold.ts'
import { isPointInsideRoundedWorld } from '../src/game/world-boundary.ts'

const forward = { movement: { forward: 1, turn: 0 }, speed: 100 }

function moveShips(
  players: Parameters<typeof moveShipsWithInertia>[0], chests: Parameters<typeof moveShipsWithInertia>[1],
  inputs: ReadonlyMap<string, { movement: MovementInput, speed: number }>, delta: number, worldHalfSize: number,
  cornerRadiusPercent = 20,
): void {
  const commands = new Map<string, MotionCommand>([...inputs].map(([id, input]) => [id, {
    movement: input.movement, speed: input.movement.forward * input.speed,
    turnSpeed: input.movement.aimAngle === undefined ? 2.4 : 2 * Math.PI,
  }]))
  moveShipsWithInertia(players, chests, commands, delta, worldHalfSize, [], cornerRadiusPercent)
}

test('ships clamp to the rounded world', () => {
  // Arrange
  const ship = { x: 119, z: 119, scale: 1 }

  // Act
  clampShipPosition(ship, 120, 20)

  // Assert
  assert.equal(isPointInsideRoundedWorld(ship.x, ship.z, 120, 20), true)
  assert.ok(ship.x < 119)
  assert.ok(ship.z < 119)
})

test('a ship can sail through a corridor narrower than its bounding circle', () => {
  // Arrange
  const ship = { x: 15.5, z: 10, angle: 0, scale: 1 }
  const players = new Map([['ship', ship]])
  const island = {
    x: 9, z: 0, radius: 21, points: [
      { x: -4, z: -20 }, { x: 4, z: -20 }, { x: 4, z: 20 }, { x: -4, z: 20 },
    ],
  }
  const command: MotionCommand = { movement: { forward: 1, turn: 0 }, speed: 5, turnSpeed: 0 }

  // Act
  moveShipsWithInertia(players, [], new Map([['ship', command]]), 1, 20, [island])

  // Assert
  assert.ok(ship.z < 5.1)
  assert.equal(isShipPositionFree(ship, players.values(), [], 20, [island]), true)
})

test('a fast ship stops at a chest and can reverse away', () => {
  const ship = { x: 0, z: 10, angle: 0, scale: 1 }
  const players = new Map([['ship', ship]])
  const chests = [{ x: 0, z: 0 }]
  moveShips(players, chests, new Map([['ship', forward]]), 1, 120)
  assert.ok(Math.abs(ship.z - 3.3) < 2e-6)
  assert.ok(isShipPositionFree(ship, players.values(), chests, 120))
  moveShips(players, chests, new Map([['ship', { movement: { forward: -1, turn: 0 }, speed: 2 }]]), 1, 120)
  assert.ok(Math.abs(ship.z - 5.3) < 2e-6)
})

test('allied ships can overlap and sail through each other', () => {
  // Arrange
  const first = { x: 0, z: 8, angle: 0, scale: 1, fleetId: 'owner' }
  const second = { x: 0, z: 0, angle: 0, scale: 1, fleetId: 'owner' }
  const players = new Map([['first', first], ['second', second]])
  const command: MotionCommand = { movement: { forward: 1, turn: 0 }, speed: 12, turnSpeed: 2.4 }

  // Act
  moveShipsWithInertia(players, [], new Map([['first', command]]), 1, 120)
  const allowed = isShipPositionFree({ ...first, z: 0 }, players.values(), [], 120)

  // Assert
  assert.ok(Math.abs(first.z + 4) < 1e-8)
  assert.equal(allowed, true)
})

test('collisions remove blocked momentum and allow reversing away', () => {
  const ship = { x: 0, z: 5, angle: 0, scale: 1 }
  const command: MotionCommand = { movement: { forward: 0, turn: 0 }, speed: 10, turnSpeed: 2.4 }
  const players = new Map([['ship', ship]])
  const commands = new Map([['ship', command]])
  moveShipsWithInertia(players, [{ x: 0, z: 0 }], commands, 1, 120)
  assert.ok(Math.abs(ship.z - 3.3) < 2e-6)
  assert.ok(Math.abs(command.speed) < 1e-8)
  command.speed = -2
  moveShipsWithInertia(players, [{ x: 0, z: 0 }], commands, 1, 120)
  assert.ok(Math.abs(ship.z - 5.3) < 2e-6)
})

test('wind adds drift without changing the ship propulsion speed', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1 }
  const command: MotionCommand = {
    movement: { forward: 0, turn: 0 }, speed: 10, turnSpeed: 2.4, windVelocity: { x: 2, z: 0 },
  }
  moveShipsWithInertia(new Map([['ship', ship]]), [], new Map([['ship', command]]), 0.5, 120)
  assert.equal(ship.x, 1)
  assert.equal(ship.z, -5)
  assert.equal(command.speed, 10)
})

test('very high speeds cannot skip a chest within a tick', () => {
  const ship = { x: 0, z: 10, angle: 0, scale: 1 }
  const players = new Map([['ship', ship]])
  moveShips(players, [{ x: 0, z: 0 }], new Map([['ship', {
    movement: { forward: 1, turn: 0 }, speed: 1e12,
  }]]), 1, 120)
  assert.ok(Math.abs(ship.z - 3.3) < 2e-6)
})

test('a grown ship collides using its scaled hull', () => {
  const ship = { x: 0, z: 10, angle: 0, scale: 1.6 }
  moveShips(new Map([['ship', ship]]), [{ x: 0, z: 0 }], new Map([['ship', forward]]), 1, 120)
  assert.ok(Math.abs(ship.z - 4.86) < 2e-6)
})

test('two fast ships stop symmetrically without passing through each other', () => {
  const first = { x: 0, z: 6, angle: 0, scale: 1 }
  const second = { x: 0, z: -6, angle: Math.PI, scale: 1 }
  const players = new Map([['b', second], ['a', first]])
  moveShips(players, [], new Map([['a', forward], ['b', forward]]), 1, 120)
  assert.ok(Math.abs(first.z - 2.6) < 2e-6)
  assert.ok(Math.abs(second.z + 2.6) < 2e-6)
  assert.ok(isShipPositionFree(first, players.values(), [], 120))
})

test('a moving ship cannot push a stationary ship and can slide along a chest', () => {
  const first = { x: 0, z: 6, angle: 0, scale: 1 }
  const second = { x: 0, z: 0, angle: 0, scale: 1 }
  const players = new Map([['a', first], ['b', second]])
  moveShips(players, [], new Map([['a', forward]]), 1, 120)
  assert.ok(Math.abs(first.z - 4.2) < 2e-6)
  assert.equal(second.z, 0)

  const ship = { x: 3, z: 5, angle: Math.PI / 4, scale: 1 }
  const chests = [{ x: 0, z: 0 }]
  const oneShip = new Map([['a', ship]])
  moveShips(oneShip, chests, new Map([['a', { movement: { forward: 1, turn: 0 }, speed: 6 }]]), 1, 120)
  assert.ok(ship.x < 0 && ship.z > 2)
  assert.ok(isShipPositionFree(ship, oneShip.values(), chests, 120))
})

test('a ship touching a chest can turn in either direction without overlapping it', () => {
  for (const scale of [1, 1.6]) {
    for (const direction of [-1, 1]) {
      const ship = { x: 0, z: 2.6 * scale + 0.7, angle: 0, scale }
      const chests = [{ x: 0, z: 0 }]
      const initialZ = ship.z
      aimShip(ship, direction * Math.PI / 2, [ship], chests, 120)
      assert.ok(Math.abs(ship.angle - direction * Math.PI / 2) < 1e-7)
      assert.ok(isShipPositionFree(ship, [ship], chests, 120))
      assert.ok(Math.hypot(ship.x, ship.z - initialZ) < 3 * scale)
    }
  }
})

test('a ship can turn while touching another ship without moving it', () => {
  const ship = { x: 0, z: 4.2, angle: 0, scale: 1 }
  const other = { x: 0, z: 0, angle: 0, scale: 1 }
  aimShip(ship, Math.PI / 2, [ship, other], [], 120)
  assert.ok(Math.abs(ship.angle - Math.PI / 2) < 1e-7)
  assert.ok(isShipPositionFree(ship, [ship, other], [], 120))
  assert.deepEqual(other, { x: 0, z: 0, angle: 0, scale: 1 })
})

test('keyboard steering works while sailing into a chest', () => {
  const ship = { x: 0, z: 3.3, angle: 0, scale: 1 }
  const players = new Map([['ship', ship]])
  const chests = [{ x: 0, z: 0 }]
  const inputs = new Map([['ship', { movement: { forward: 1, turn: 1 }, speed: 11 }]])
  for (let i = 0; i < 20; i++) {
    moveShips(players, chests, inputs, 1 / 30, 120)
    assert.ok(isShipPositionFree(ship, players.values(), chests, 120))
  }
  assert.ok(ship.angle > 1)
  assert.ok(ship.x < -1)
})

test('a ship trapped between chests cannot rotate or jump through them', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1 }
  const chests = [{ x: 1.75, z: 0 }, { x: -1.75, z: 0 }]
  aimShip(ship, Math.PI / 2, [ship], chests, 120)
  assert.equal(ship.angle, 0)
  assert.equal(ship.x, 0)
  assert.equal(ship.z, 0)
  assert.ok(isShipPositionFree(ship, [ship], chests, 120))
})

test('a ship can turn near a rounded edge while keeping its hull inside', () => {
  const ship = { x: 0, z: 8, angle: 0, scale: 1 }
  const chests = [{ x: 0, z: 4.7 }]
  aimShip(ship, Math.PI / 2, [ship], chests, 10)
  assert.ok(isShipPositionFree(ship, [ship], chests, 10))
})

test('ships jammed together at the map edge remain separate', (t) => {
  const errors: string[] = []
  t.mock.method(console, 'error', (message: string) => { errors.push(message) })
  const first = { x: 3.9033, z: 7.4822, angle: 2.0698, scale: 1.1601 }
  const second = { x: -14.82, z: 12.5363, angle: 2.9811, scale: 1.1288 }
  const players = new Map([['a', first], ['b', second]])
  const inputs = new Map([
    ['a', { movement: { forward: 1, turn: 0, aimAngle: 2.269 }, speed: 84.49 }],
    ['b', { movement: { forward: 1, turn: 0, aimAngle: 2.0106 }, speed: 43.59 }],
  ])
  moveShips(players, [], inputs, 1, 20, 0)
  assert.ok(isShipPositionFree(first, players.values(), [], 20, [], 0))
  assert.ok(isShipPositionFree(second, players.values(), [], 20, [], 0))
  assert.deepEqual(errors, [])
})

test('a ship cannot sail past the rounded world corner', () => {
  // Arrange
  const ship = { x: 10, z: 10, angle: -3 * Math.PI / 4, scale: 1 }
  const players = new Map([['ship', ship]])
  const command: MotionCommand = { movement: { forward: 1, turn: 0 }, speed: 20, turnSpeed: 0 }

  // Act
  moveShipsWithInertia(players, [], new Map([['ship', command]]), 1, 20, [], 20)

  // Assert
  assert.ok(Math.hypot(ship.x - 10, ship.z - 10) < 20)
  assert.equal(isShipPositionFree(ship, players.values(), [], 20, [], 20), true)
})

test('growth relocates to the nearest free position without moving another ship', () => {
  const stages = loadGameConfig(undefined, null).ships.sailShip.stages
  const ship = { x: 0, z: 0, angle: 0, gold: 24, health: 25, maxHealth: 100, stage: 0, scale: 1 }
  const other = { x: 1.8, z: 0, angle: 0, gold: 0, health: 100, maxHealth: 100, stage: 0, scale: 1 }
  const players = new Map([['a', ship], ['b', other]])
  const coins = new Map([['coin', { x: 0, z: 0 }]])
  assert.deepEqual(collectGold(coins, players, 120, stages, []), ['coin'])
  assert.equal(ship.stage, 1)
  assert.equal(ship.health, 200)
  assert.ok(Math.abs(ship.x + 0.155) < 1e-7)
  assert.equal(other.x, 1.8)
  assert.ok(isShipPositionFree(ship, players.values(), [], 120))
})

test('a ship remains unspawned or ungrown if the entire map is blocked', () => {
  const ship = { x: 0, z: 0, angle: 0, scale: 1.3 }
  const chests = [{ x: 0, z: 0 }]
  assert.equal(findFreePosition(ship, [], chests, 3), undefined)
  const stages = loadGameConfig(undefined, null).ships.sailShip.stages
  const growing = { x: 0, z: 0, angle: 0, gold: 24, health: 25, maxHealth: 100, stage: 0, scale: 1 }
  const coins = new Map([['coin', { x: 0, z: 0 }]])
  assert.deepEqual(collectGold(coins, new Map([['a', growing]]), 3, stages, chests), [])
  assert.equal(growing.gold, 24)
  assert.equal(coins.size, 1)
})
