import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { shipCollisionRadius } from '../src/game/events/icebergs.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { Iceberg } from '../src/rooms/ocean/state.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string, timeout = 6000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('iceberg impact pushes only out of contact, slows without stopping, and deals one hit per freeze', async (t) => {
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config,
    map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
    },
    bots: { ...config.bots, enabled: false, count: 0 },
    events: { ...config.events, iceberg: { ...config.events.iceberg, count: 0 } },
    weather: {
      ...config.weather,
      wind: { ...config.weather.wind, chance: 0 },
      sunny: { chance: 1 },
      thunderstorm: { chance: 0 },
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

  const roomClient = await client.joinOrCreate('ocean', { name: 'Frozen' })
  rooms.push(roomClient)
  const room = matchMaker.getLocalRoomById(roomClient.roomId)
  assert.ok(room instanceof OceanRoom)
  const player = room.state.players.get(roomClient.sessionId)
  assert.ok(player)
  player.x = 0
  player.z = 0
  player.angle = 0
  const iceberg = new Iceberg()
  iceberg.x = 0
  iceberg.z = 0
  iceberg.radius = 3
  iceberg.ttlSeconds = 20
  room.state.icebergs.set('test', iceberg)

  await waitFor(() => player.health === player.maxHealth - 10 &&
    roomClient.state.players.get(roomClient.sessionId)?.frozen === true, 'first iceberg hit')
  const pushedDistance = Math.hypot(player.x - iceberg.x, player.z - iceberg.z)
  const contactRadius = iceberg.radius + shipCollisionRadius(player.scale)
  assert.ok(
    pushedDistance >= contactRadius && pushedDistance <= contactRadius + 2.5,
    `push distance ${pushedDistance}; player ${player.x},${player.z}; iceberg ${iceberg.x},${iceberg.z}; ` +
      `contact radius ${contactRadius}`,
  )

  const beforeMovement = player.z
  roomClient.send('move', { forward: 1, turn: 0, aimAngle: 0 })
  await waitFor(() => player.z < beforeMovement - 0.25, 'movement while slowed')
  roomClient.send('move', { forward: 0, turn: 0, aimAngle: 0 })

  player.x = 0
  player.z = 0
  await waitFor(() => player.z < -contactRadius, 'second collision push')
  assert.equal(player.health, player.maxHealth - 10)
  roomClient.send('fire')
  await waitFor(() => room.state.projectiles.size > 0, 'shot while frozen')
  assert.equal(player.health, player.maxHealth - 10)
  await waitFor(() => roomClient.state.players.get(roomClient.sessionId)?.frozen === false,
    'freeze state expiration', 6000)
})
