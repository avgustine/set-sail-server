import assert from 'node:assert/strict'
import test from 'node:test'
import { createIcebergSystem, type IcebergEntity } from '../src/game/events/icebergs.ts'

function iceberg(x = 0, z = 0, ttlSeconds = 20): IcebergEntity {
  return { x, z, radius: 3, ttlSeconds }
}

test('icebergs spawn away from ships, move with wind, and expire after their lifetime', () => {
  const icebergs = new Map<string, IcebergEntity>()
  const players = new Map<string, { x: number, z: number, angle: number, scale: number, health: number }>([
    ['ship', { x: -37.6, z: -37.6, angle: 0, scale: 1, health: 100 }],
  ])
  const system = createIcebergSystem(
    icebergs, { count: 2, rarity: 1, ttlSeconds: 20 }, () => players, () => [], 50,
    () => iceberg(), () => 0.1,
  )

  system.rollSpawn()
  assert.equal(icebergs.size, 0)
  players.clear()
  system.rollSpawn()
  assert.equal(icebergs.size, 1)

  const spawned = icebergs.values().next().value
  assert.ok(spawned)
  const spawnedAt = { x: spawned.x, z: spawned.z }
  system.update(1, { x: 2, z: -1 }, () => {})
  assert.equal(spawned.x, Math.max(-47, Math.min(47, spawnedAt.x + 6)))
  assert.equal(spawned.z, Math.max(-47, Math.min(47, spawnedAt.z - 3)))
  assert.equal(spawned.ttlSeconds, 19)

  system.update(19, { x: 0, z: 0 }, () => {})
  assert.equal(icebergs.size, 0)
})

test('bound spawn places icebergs within 50 meters of the configured map edge', () => {
  const distanceFromCenter = {
    s: (position: IcebergEntity) => position.z,
    w: (position: IcebergEntity) => -position.x,
    n: (position: IcebergEntity) => -position.z,
    e: (position: IcebergEntity) => position.x,
  } as const
  for (const boundSpawn of ['s', 'w', 'n', 'e'] as const) {
    const icebergs = new Map<string, IcebergEntity>()
    const system = createIcebergSystem(
      icebergs, { count: 1, rarity: 1, ttlSeconds: 20, boundSpawn },
      () => [], () => [], 100, () => iceberg(), () => 0.5,
    )
    system.rollSpawn()
    const spawned = icebergs.values().next().value
    assert.ok(spawned)
    const distanceToEdge = 100 - distanceFromCenter[boundSpawn](spawned)
    assert.ok(distanceToEdge >= 3 && distanceToEdge <= 50, `${boundSpawn}: ${distanceToEdge}`)
  }
})

test('iceberg collision fires once per contact and again after ships separate', () => {
  const icebergs = new Map<string, IcebergEntity>([['ice', iceberg()]])
  const ship = { x: 5, z: 0, angle: 0, scale: 1, health: 100 }
  const players = new Map([['ship', ship]])
  const system = createIcebergSystem(
    icebergs, { count: 1, rarity: 0, ttlSeconds: 20 }, () => players, () => [], 50,
    () => iceberg(),
  )
  const collisions: { playerId: string, normal: { x: number, z: number } }[] = []
  const onCollision = (playerId: string, _iceberg: IcebergEntity, normal: { x: number, z: number }) => {
    collisions.push({ playerId, normal })
  }

  system.update(0, { x: 0, z: 0 }, onCollision)
  system.update(0, { x: 0, z: 0 }, onCollision)
  assert.equal(collisions.length, 1)
  assert.equal(collisions[0]?.playerId, 'ship')
  assert.equal(collisions[0]?.normal.x, 1)

  ship.x = 100
  system.update(0, { x: 0, z: 0 }, onCollision)
  ship.x = 5
  system.update(0, { x: 0, z: 0 }, onCollision)
  assert.equal(collisions.length, 2)
})
