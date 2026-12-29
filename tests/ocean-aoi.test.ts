import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { Iceberg } from '../src/rooms/ocean/state.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('clients receive only nearby entities while leaderboards remain global', async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config,
    map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    bots: { ...config.bots, enabled: false, count: 0 },
    weather: {
      ...config.weather,
      wind: { ...config.weather.wind, chance: 0 },
      sunny: { chance: 1 },
      thunderstorm: { chance: 0 },
    },
    events: { ...config.events, iceberg: { ...config.events.iceberg, count: 0 } },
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
  let fireRejected = false
  first.onMessage('fire_rejected', () => { fireRejected = true })
  let leaderboard: { id: string, name: string, gold: number }[] = []
  first.onMessage('leaderboard_update', (entries: typeof leaderboard) => { leaderboard = entries })
  const second = await client.joinOrCreate('ocean', { name: 'Second' })
  rooms.push(second)
  second.onMessage('leaderboard_update', () => {})
  const serverRoom = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const firstPlayer = serverRoom.state.players.get(first.sessionId)
  const secondPlayer = serverRoom.state.players.get(second.sessionId)
  assert.ok(firstPlayer && secondPlayer)
  await waitFor(() => first.state?.players?.has(first.sessionId) && second.state?.players?.has(second.sessionId),
    'own ships')

  const firstPosition = -config.map.size * 0.35
  const secondPosition = config.map.size * 0.35
  const firstNearbyPosition = firstPosition + 20
  const secondNearbyPosition = secondPosition - 20
  firstPlayer.x = firstPosition
  firstPlayer.z = firstPosition
  secondPlayer.x = secondPosition
  secondPlayer.z = secondPosition
  for (const coin of serverRoom.state.coins.values()) {
    coin.x = firstNearbyPosition
    coin.z = firstNearbyPosition
  }
  for (const chest of serverRoom.state.chests.values()) {
    chest.x = firstNearbyPosition
    chest.z = firstNearbyPosition
  }
  await waitFor(() => first.state.players?.has(second.sessionId) === false &&
    second.state.players?.has(first.sessionId) === false, 'distant ships removed from views')
  await waitFor(() => first.state.coins?.size === serverRoom.state.coins.size &&
    (second.state.coins?.size ?? 0) === 0, 'nearby-only coin state')
  await waitFor(() => first.state.chests?.size === serverRoom.state.chests.size &&
    (second.state.chests?.size ?? 0) === 0, 'nearby-only chest state')

  const iceberg = new Iceberg()
  iceberg.x = firstNearbyPosition
  iceberg.z = firstNearbyPosition
  iceberg.radius = 3
  iceberg.ttlSeconds = 20
  serverRoom.state.icebergs.set('test', iceberg)
  await waitFor(() => first.state.icebergs?.has('test') &&
    second.state.icebergs?.has('test') === false, 'nearby-only iceberg state')

  await waitFor(() => leaderboard.some(({ id }) => id === second.sessionId), 'global leaderboard update')

  first.send('fire')
  await waitFor(() => serverRoom.state.projectiles.size > 0 || fireRejected, 'fire request processed')
  assert.equal(fireRejected, false)
  const firstServerClient = serverRoom.clients.find(({ sessionId }) => sessionId === first.sessionId)
  await waitFor(() => {
    const projectile = serverRoom.state.projectiles.values().next().value
    return !!projectile && !!firstServerClient?.view?.has(projectile)
  }, 'projectile added to server view')
  await waitFor(() => (first.state.projectiles?.size ?? 0) > 0, 'nearby projectile')
  assert.equal(second.state.projectiles?.size ?? 0, 0)

  for (const coin of serverRoom.state.coins.values()) {
    coin.x = secondNearbyPosition
    coin.z = secondNearbyPosition
  }
  for (const chest of serverRoom.state.chests.values()) {
    chest.x = secondNearbyPosition
    chest.z = secondNearbyPosition
  }
  iceberg.x = secondNearbyPosition
  iceberg.z = secondNearbyPosition
  await waitFor(() => first.state.icebergs?.has('test') === false &&
    second.state.icebergs?.has('test'), 'iceberg visibility transferred between clients')
  const coinId = serverRoom.state.coins.keys().next().value
  const chestId = serverRoom.state.chests.keys().next().value
  assert.ok(coinId !== undefined && chestId !== undefined)
  await waitFor(() => !first.state.coins?.has(coinId) && second.state.coins?.has(coinId),
    'coin visibility transferred between clients')
  await waitFor(() => !first.state.chests?.has(chestId) && second.state.chests?.has(chestId),
    'chest visibility transferred between clients')

  secondPlayer.x = firstPosition + 60
  secondPlayer.z = firstPosition + 60
  await waitFor(() => first.state.players?.has(second.sessionId), 'ship entering interest area')
  secondPlayer.x = secondPosition
  secondPlayer.z = secondPosition
  await waitFor(() => first.state.players?.has(second.sessionId) === false, 'ship leaving interest area')
})
