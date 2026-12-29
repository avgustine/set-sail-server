import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { shipCollisionRadius } from '../src/game/events/icebergs.ts'
import { loadGameConfig } from '../src/game-config.ts'
import { isShipPositionFree } from '../src/game/ship/collision/geometry.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { worldCircles } from '../src/rooms/ocean/ocean-player.ts'
import { Chest } from '../src/rooms/ocean/state.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

for (const debug of [false, true]) {
  test(`debug actions are ${debug ? 'enabled' : 'disabled'} on the server`, { timeout: 20000 }, async (t) => {
    t.mock.method(console, 'info', () => {})
    const config = loadGameConfig(undefined, null)
    const server = createGameServer({
      ...config, worldRewards: {
        ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
      }, weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
      events: {
        hurricane: { ...config.events.hurricane, count: 0 },
        iceberg: { ...config.events.iceberg, count: 0 },
      },
    }, debug)
    await listenGameServer(server, 0, '127.0.0.1')
    const address = server.transport.server?.address()
    assert.ok(address && typeof address !== 'string')
    const client = new Client(`http://127.0.0.1:${address.port}`)
    const rooms: Awaited<ReturnType<typeof client.joinOrCreate>>[] = []
    t.after(async () => {
      await Promise.all(rooms.map((room) => room.leave()))
      await server.gracefullyShutdown(false)
    })
    const target = await client.joinOrCreate('ocean', { name: 'Target', debug: true })
    rooms.push(target)
    const observer = await client.joinOrCreate('ocean', { name: 'Observer' })
    rooms.push(observer)
    const room = matchMaker.getLocalRoomById(target.roomId)
    assert.ok(room instanceof OceanRoom)
    const ship = room.state.players.get(target.sessionId)
    const other = room.state.players.get(observer.sessionId)
    assert.ok(ship && other)
    const strikes: { x: number, z: number, targetId: string }[] = []
    const seen: { x: number, z: number, targetId: string }[] = []
    const rejected: { reason: string }[] = []
    target.onMessage('lightning_strike', (event) => strikes.push(event))
    observer.onMessage('lightning_strike', (event) => seen.push(event))
    target.onMessage('debug_rejected', (event) => rejected.push(event))

    target.send('debug_lightning', { targetId: observer.sessionId })
    if (!debug) {
      target.send('debug_gold', { targetId: observer.sessionId, amount: 1000 })
      target.send('debug_teleport', { direction: 'south' })
      target.send('debug_hurricane')
      target.send('debug_iceberg')
      target.send('debug_wind', { mode: 'calm' })
      await waitFor(() => rejected.length === 6, 'debug rejections')
      assert.deepEqual(rejected.map((event) => event.reason), Array(6).fill('disabled'))
      await delay(1200)
      assert.equal(ship.burning, false)
      assert.equal(ship.health, ship.maxHealth)
      assert.equal(ship.gold, 0)
      assert.equal(other.gold, 0)
      assert.deepEqual(strikes, [])
      assert.deepEqual(seen, [])
      assert.equal(room.state.weather.hurricanes.size, 0)
      return
    }

    await waitFor(() => strikes.length === 1 && seen.length === 1 &&
      observer.state.players.get(target.sessionId)?.burning === true, 'shared lightning and burning')
    assert.deepEqual(strikes[0], { x: ship.x, z: ship.z, targetId: target.sessionId })
    assert.deepEqual(seen[0], strikes[0])
    assert.equal(other.burning, false)
    target.send('debug_iceberg')
    await waitFor(() => room.state.icebergs.size === 1 && target.state.icebergs?.size === 1,
      'debug iceberg spawn')
    const iceberg = room.state.icebergs.values().next().value
    assert.ok(iceberg)
    assert.ok(Math.hypot(iceberg.x - ship.x, iceberg.z - ship.z) >= 13)
    target.send('debug_gold', { targetId: observer.sessionId, amount: 1000 })
    await waitFor(() => observer.state.players.get(target.sessionId)?.gold === 25 &&
      target.state.players.get(target.sessionId)?.stage === 1, 'shared first growth')
    assert.deepEqual([ship.gold, ship.stage, ship.maxHealth, other.gold], [25, 1, 200, 0])
    target.send('debug_gold')
    await waitFor(() => observer.state.players.get(target.sessionId)?.gold === 50 &&
      target.state.players.get(target.sessionId)?.stage === 2, 'shared second growth')
    assert.deepEqual([ship.gold, ship.stage, ship.maxHealth], [50, 2, 300])
    target.send('debug_lightning')
    await waitFor(() => strikes.length === 2 && seen.length === 2, 'repeated lightning')
    await waitFor(() => ship.health === ship.maxHealth - 5, 'first burn damage')
    await delay(4500)
    assert.equal(ship.burning, true)
    await waitFor(() => !ship.burning, 'extended burn completion', 7000)
    assert.equal(ship.health, ship.maxHealth - 50)
    assert.equal(observer.state.players.get(observer.sessionId)?.burning, false)
    assert.deepEqual(rejected, [])
  })
}

test('debug wind switches between calm and maximum configured wind for all clients', async (t) => {
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const wind = { ...config.weather.wind, chance: 0 }
  wind.strategy = ['sw', 'ne']
  const server = createGameServer({
    ...config, worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
    }, weather: { ...config.weather, wind, sunny: { chance: 1 } },
  }, true)
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const rooms: Awaited<ReturnType<typeof client.joinOrCreate>>[] = []
  t.after(async () => {
    await Promise.all(rooms.map((room) => room.leave()))
    await server.gracefullyShutdown(false)
  })

  const first = await client.joinOrCreate('ocean', { name: 'First' })
  rooms.push(first)
  const second = await client.joinOrCreate('ocean', { name: 'Second' })
  rooms.push(second)
  const room = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(room instanceof OceanRoom)
  await waitFor(() => first.state?.weather?.windDirection === 'calm' &&
    second.state?.weather?.windDirection === 'calm', 'initial calm wind')
  first.send('debug_wind', { mode: 'max' })
  await waitFor(() => first.state.weather.windSpeedMS === wind.strengthUpToMS &&
    second.state.weather.windSpeedMS === wind.strengthUpToMS, 'maximum wind replication')
  assert.ok(['sw', 'ne'].includes(first.state.weather.windDirection))
  assert.equal(first.state.weather.windDirection, second.state.weather.windDirection)

  first.send('debug_wind', { mode: 'calm' })
  await waitFor(() => first.state.weather.windDirection === 'calm' && second.state.weather.windDirection === 'calm' &&
    first.state.weather.windSpeedMS === 0 && second.state.weather.windSpeedMS === 0, 'calm wind replication')
})

test('debug hurricane follows the requester, is shared and can be replaced', async (t) => {
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
    },
    weather: { wind: { ...config.weather.wind, chance: 0 }, rain: { chance: 1 } },
    events: {
      hurricane: { count: 2, rarity: 1, categoryUpTo: 5 },
      iceberg: { ...config.events.iceberg, count: 0 },
    },
  }, true)
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const rooms: Awaited<ReturnType<typeof client.joinOrCreate>>[] = []
  t.after(async () => {
    await Promise.all(rooms.map((room) => room.leave()))
    await server.gracefullyShutdown(false)
  })
  const first = await client.joinOrCreate('ocean', { name: 'First' })
  rooms.push(first)
  const second = await client.joinOrCreate('ocean', { name: 'Second' })
  rooms.push(second)
  const room = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(room instanceof OceanRoom)
  const ship = room.state.players.get(first.sessionId)
  const other = room.state.players.get(second.sessionId)
  assert.ok(ship && other)
  await waitFor(() => first.state?.weather?.hurricanes?.size === 2 &&
    second.state?.weather?.hurricanes?.size === 2, 'initial hurricane snapshot')
  const naturalIds = [...room.state.weather.hurricanes.keys()]
  for (const id of naturalIds) {
    const natural = first.state.weather.hurricanes.get(id)
    assert.ok(natural.category >= 1 && natural.category <= 5)
    assert.equal(natural.angularVelocity, 0.16 * natural.category)
    assert.ok(Math.abs(natural.x) <= config.map.size / 2 && Math.abs(natural.z) <= config.map.size / 2)
    const observed = second.state.weather.hurricanes.get(id)
    for (const field of ['x', 'z', 'eyeRadius', 'wallRadius', 'outerRadius', 'category', 'angularVelocity']) {
      assert.equal(observed[field], natural[field])
    }
  }
  ship.x = 11
  ship.z = -7
  first.send('debug_hurricane', { x: 999, z: 999 })
  await waitFor(() => first.state.weather.hurricanes.size === 2 &&
    second.state.weather.hurricanes.size === 2 && !first.state.weather.hurricanes.has(naturalIds[0]) &&
    !second.state.weather.hurricanes.has(naturalIds[0]), 'shared hurricane')
  const debugId = [...room.state.weather.hurricanes.keys()].find((id) => !naturalIds.includes(id))!
  assert.ok(debugId)
  for (const playerRoom of [first, second]) {
    const hurricane = playerRoom.state.weather.hurricanes.get(debugId)
    assert.deepEqual(
      [hurricane.x, hurricane.z, hurricane.eyeRadius, hurricane.wallRadius, hurricane.outerRadius],
      [11, -7, 20, 40, 65],
    )
    assert.ok(hurricane.category >= 1 && hurricane.category <= 5)
    assert.equal(hurricane.angularVelocity, 0.16 * hurricane.category)
  }
  const late = await client.joinOrCreate('ocean', { name: 'Late' })
  rooms.push(late)
  await waitFor(() => late.state?.weather?.hurricanes?.size === 2, 'late hurricane snapshot')
  assert.deepEqual([late.state.weather.hurricanes.get(debugId).x, late.state.weather.hurricanes.get(debugId).z], [11, -7])
  assert.deepEqual([...late.state.weather.hurricanes.keys()], [...first.state.weather.hurricanes.keys()])
  for (const id of late.state.weather.hurricanes.keys()) {
    const observed = late.state.weather.hurricanes.get(id)
    const existing = first.state.weather.hurricanes.get(id)
    for (const field of ['x', 'z', 'eyeRadius', 'wallRadius', 'outerRadius', 'category', 'angularVelocity']) {
      assert.equal(observed[field], existing[field])
    }
  }
  await waitFor(() => {
    const phase = first.state.weather.hurricanes.get(debugId).phase
    return phase > 0.1 && phase === second.state.weather.hurricanes.get(debugId).phase &&
      phase === late.state.weather.hurricanes.get(debugId).phase
  }, 'shared progressing rotation')
  for (const id of naturalIds.slice(1)) {
    await waitFor(() => first.state.weather.hurricanes.get(id).phase === second.state.weather.hurricanes.get(id).phase &&
      first.state.weather.hurricanes.get(id).phase === late.state.weather.hurricanes.get(id).phase,
    'shared natural rotation')
  }

  other.x = -36
  other.z = 20
  second.send('debug_hurricane')
  await waitFor(() => first.state.weather.hurricanes.size === 2 &&
    !first.state.weather.hurricanes.has(debugId) && !late.state.weather.hurricanes.has(debugId),
  'replacement hurricane')
  const replacementId = [...room.state.weather.hurricanes.keys()].find((id) => !naturalIds.includes(id))!
  await waitFor(() => {
    const hurricane = first.state.weather.hurricanes.get(replacementId)
    const secondHurricane = second.state.weather.hurricanes.get(replacementId)
    const lateHurricane = late.state.weather.hurricanes.get(replacementId)
    return hurricane && secondHurricane && lateHurricane && hurricane.x === -36 && hurricane.z === 20 &&
      hurricane.phase === secondHurricane.phase && hurricane.phase === lateHurricane.phase
  }, 'shared replacement rotation')
  assert.ok(room.state.weather.hurricanes.has(naturalIds[1]))
  assert.deepEqual([room.state.weather.hurricanes.get(replacementId).x, room.state.weather.hurricanes.get(replacementId).z], [-36, 20])
  assert.equal(room.weatherAt(-36, 20).get('sunny'), 1)
  const beforeRefresh = [...room.state.weather.hurricanes.keys()]
  room['weather'].update(performance.now() + 90_001)
  const afterRefresh = [...room.state.weather.hurricanes.keys()]
  assert.equal(afterRefresh.length, 2)
  assert.ok(afterRefresh.every((id) => !beforeRefresh.includes(id)))
  await waitFor(() => [first, second, late].every((playerRoom) =>
    playerRoom.state.weather.hurricanes.size === 2 &&
    afterRefresh.every((id) => playerRoom.state.weather.hurricanes.has(id)) &&
    beforeRefresh.every((id) => !playerRoom.state.weather.hurricanes.has(id))), 'refreshed hurricane snapshots')
})

test('debug teleport moves only the requesting ship safely and synchronizes all clients', { timeout: 20000 }, async (t) => {
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, size: 240, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
    }, weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
    ships: { ...config.ships, sailShip: { ...config.ships.sailShip, windResponse: 0 } },
  }, true)
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const rooms: Awaited<ReturnType<typeof client.joinOrCreate>>[] = []
  t.after(async () => {
    await Promise.all(rooms.map((room) => room.leave()))
    await server.gracefullyShutdown(false)
  })
  const target = await client.joinOrCreate('ocean', { name: 'Target' })
  rooms.push(target)
  const observer = await client.joinOrCreate('ocean', { name: 'Observer' })
  rooms.push(observer)
  const room = matchMaker.getLocalRoomById(target.roomId)
  assert.ok(room instanceof OceanRoom)
  const ship = room.state.players.get(target.sessionId)
  const other = room.state.players.get(observer.sessionId)
  assert.ok(ship && other)
  const events: { targetId: string, x: number, z: number }[] = []
  const seen: typeof events = []
  const rejected: { reason: string }[] = []
  target.onMessage('ship_teleported', (event) => events.push(event))
  observer.onMessage('ship_teleported', (event) => seen.push(event))
  target.onMessage('debug_rejected', (event) => rejected.push(event))

  target.send('debug_teleport', { direction: 'up' })
  await waitFor(() => rejected.length === 1, 'invalid direction rejection')
  assert.equal(rejected[0].reason, 'invalid_direction')
  assert.equal(events.length, 0)

  const limit = room.state.worldSize / 2 - shipCollisionRadius(ship.scale)
  const otherPosition = { x: other.x, z: other.z }
  target.send('move', { forward: 1, turn: 0 })
  await delay(200)
  for (const [direction, x, z] of [
    ['north', 0, -limit], ['south', 0, limit], ['east', limit, 0], ['west', -limit, 0],
  ] as const) {
    const count = events.length + 1
    target.send('debug_teleport', { direction, targetId: observer.sessionId })
    await waitFor(() => events.length === count && seen.length === count, `${direction} teleport`)
    assert.deepEqual(events.at(-1), { targetId: target.sessionId, x, z })
    assert.deepEqual(seen.at(-1), events.at(-1))
    assert.ok(Math.abs(ship.x - x) < 1e-5 && Math.abs(ship.z - z) < 1e-5)
    assert.ok(Math.abs(observer.state.players.get(target.sessionId)!.x - x) < 1e-5 &&
      Math.abs(observer.state.players.get(target.sessionId)!.z - z) < 1e-5)
  }
  await delay(150)
  assert.ok(Math.abs(ship.x + limit) < 1e-5 && Math.abs(ship.z) < 1e-5)
  assert.deepEqual([other.x, other.z], [otherPosition.x, otherPosition.z])

  const chest = new Chest()
  chest.x = 0
  chest.z = limit
  room.state.chests.set('blocking', chest)
  target.send('debug_teleport', { direction: 'south' })
  await waitFor(() => events.length === 5 && seen.length === 5, 'teleport around chest')
  assert.notDeepEqual([ship.x, ship.z], [0, limit])
  assert.ok(isShipPositionFree(ship, [other], [chest], room.state.worldSize / 2, worldCircles(room.state, [])))
  assert.ok(ship.z > limit - 10)
})
