import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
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

test('rum bottles are shared, heal a damaged player and respawn after the configured delay', async (t) => {
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config,
    map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards,
      goldCount: 0,
      rumBottlesCounts: 1,
      rumBottleRestoreHP: 25,
      rumBottleRespawnAfterSeconds: 0.2,
      chests: { ...config.worldRewards.chests, count: 0 },
    },
    bots: { ...config.bots, enabled: false, count: 0 },
    weather: { ...config.weather, wind: { ...config.weather.wind, chance: 0 } },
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

  const playerRoom = await client.joinOrCreate('ocean', { name: 'Sailor' })
  rooms.push(playerRoom)
  const observerRoom = await client.joinOrCreate('ocean', { name: 'Observer' })
  rooms.push(observerRoom)
  const serverRoom = matchMaker.getLocalRoomById(playerRoom.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const ship = serverRoom.state.players.get(playerRoom.sessionId)!
  const observer = serverRoom.state.players.get(observerRoom.sessionId)!
  const bottle = [...serverRoom.state.rumBottles.values()][0]
  assert.ok(bottle)
  ship.x = bottle.x
  ship.z = bottle.z
  observer.x = bottle.x
  observer.z = bottle.z
  await waitFor(() =>
    playerRoom.state?.rumBottles?.size === 1 && observerRoom.state?.rumBottles?.size === 1,
  'bottle visible to nearby players')

  ship.health = ship.maxHealth - 30
  await waitFor(() => ship.health === ship.maxHealth - 5 && serverRoom.state.rumBottles.size === 0,
    'authoritative bottle healing')
  ship.x = ship.z = 0
  observer.x = observer.z = 0
  await waitFor(() => serverRoom.state.rumBottles.size === 1, 'delayed bottle respawn')
  const respawnedBottle = [...serverRoom.state.rumBottles.values()][0]!
  ship.health = ship.maxHealth
  ship.x = respawnedBottle.x
  ship.z = respawnedBottle.z
  observer.x = respawnedBottle.x
  observer.z = respawnedBottle.z
  await waitFor(() => playerRoom.state?.rumBottles?.size === 1 && observerRoom.state?.rumBottles?.size === 1,
    'respawned bottle synchronized')
})
