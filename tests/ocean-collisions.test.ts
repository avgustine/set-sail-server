import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { isShipPositionFree } from '../src/game/ship/collision/geometry.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('clients see authoritative ship and chest collisions', async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, rumBottlesCounts: 0,
      chests: { ...config.worldRewards.chests, count: 1 },
    },
  })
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
  const serverRoom = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const ship = serverRoom.state.players.get(first.sessionId)
  const other = serverRoom.state.players.get(second.sessionId)
  const chest = serverRoom.state.chests.values().next().value
  assert.ok(ship && other && chest)
  assert.ok(isShipPositionFree(ship, serverRoom.state.players.values(), serverRoom.state.chests.values(), 120))
  assert.ok(isShipPositionFree(other, serverRoom.state.players.values(), serverRoom.state.chests.values(), 120))

  ship.x = other.x = 0
  ship.z = 4
  other.z = -4
  ship.angle = 0
  other.angle = Math.PI
  chest.x = 50
  chest.z = 50
  first.send('move', { forward: 1, turn: 0, aimAngle: 0 })
  second.send('move', { forward: 1, turn: 0, aimAngle: Math.PI })
  await waitFor(() => Math.abs(ship.z - other.z - 5.2) < 0.01, 'head-on collision')
  const firstContact = ship.z
  const secondContact = other.z
  await delay(150)
  assert.ok(Math.abs(ship.z - firstContact) < 0.01 && Math.abs(other.z - secondContact) < 0.01)
  await waitFor(() => Math.abs(first.state.players.get(second.sessionId).z - secondContact) < 0.01 &&
    Math.abs(second.state.players.get(first.sessionId).z - firstContact) < 0.01, 'collision on both clients')
  assert.equal(ship.health, 100)
  assert.equal(other.health, 100)

  first.send('move', { forward: 0, turn: 0 })
  second.send('move', { forward: 0, turn: 0 })
  await delay(50)
  ship.x = ship.angle = 0
  ship.z = 6
  other.x = 20
  other.z = 0
  chest.x = chest.z = 0
  first.send('move', { forward: 1, turn: 0, aimAngle: 0 })
  await waitFor(() => Math.abs(ship.z - 3.3) < 0.01, 'chest collision')
  await delay(150)
  assert.ok(Math.abs(ship.z - 3.3) < 0.01)
  await waitFor(() => Math.abs(second.state.players.get(first.sessionId).z - 3.3) < 0.01, 'chest collision on observer')

  first.send('move', { forward: 0, turn: 0, aimAngle: Math.PI / 2 })
  await waitFor(() => Math.abs(ship.angle - Math.PI / 2) < 0.01, 'mouse turn at chest')
  assert.ok(isShipPositionFree(ship, serverRoom.state.players.values(), serverRoom.state.chests.values(), 120))
  await waitFor(() => Math.abs(second.state.players.get(first.sessionId).angle - Math.PI / 2) < 0.01, 'turn on observer')

  first.send('move', { forward: 0, turn: 0 })
  await delay(50)
  ship.x = ship.angle = 0
  ship.z = 3.3
  first.send('move', { forward: 1, turn: 1 })
  await waitFor(() => ship.angle > 0.6 && ship.x < -0.5, 'keyboard turn while sailing into chest')
  assert.ok(isShipPositionFree(ship, serverRoom.state.players.values(), serverRoom.state.chests.values(), 120))
})
