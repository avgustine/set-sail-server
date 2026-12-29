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

test('growth, volleys and late-join snapshots are authoritative across clients', { timeout: 15000 }, async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, chests: { ...config.worldRewards.chests, count: 0 },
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

  const first = await client.joinOrCreate('ocean', { name: 'Grower' })
  rooms.push(first)
  const second = await client.joinOrCreate('ocean', { name: 'Observer' })
  rooms.push(second)
  const serverRoom = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const ship = serverRoom.state.players.get(first.sessionId)
  const observer = serverRoom.state.players.get(second.sessionId)
  assert.ok(ship && observer)
  ship.x = ship.z = 0
  observer.x = observer.z = 80
  for (const coin of serverRoom.state.coins.values()) {
    coin.x = coin.z = 100
  }
  const coin = serverRoom.state.coins.values().next().value
  assert.ok(coin)
  ship.gold = 24
  ship.health = 25
  coin.x = coin.z = 0
  await waitFor(() => first.state?.players?.get(first.sessionId)?.gold === 25 &&
    second.state?.players?.get(first.sessionId)?.stage === 1, 'first growth on both clients')
  for (const room of [first, second]) {
    const grown = room.state.players.get(first.sessionId)
    assert.equal(grown.health, 200)
    assert.equal(grown.maxHealth, 200)
    assert.ok(Math.abs(grown.scale - 1.3) < 0.0001)
  }

  first.send('fire')
  await waitFor(() => first.state.projectiles?.size === 2 && second.state.projectiles?.size === 2, 'two-projectile volley')
  await delay(310)
  ship.gold = 49
  ship.health = 75
  const nextCoin = serverRoom.state.coins.values().next().value
  assert.ok(nextCoin)
  nextCoin.x = nextCoin.z = 0
  await waitFor(() => first.state.players.get(first.sessionId)?.gold === 50 &&
    second.state.players.get(first.sessionId)?.stage === 2, 'second growth on both clients')
  assert.equal(first.state.players.get(first.sessionId).health, 300)
  assert.equal(second.state.players.get(first.sessionId).maxHealth, 300)
  assert.ok(Math.abs(second.state.players.get(first.sessionId).scale - 1.6) < 0.0001)
  first.send('fire')
  await waitFor(() => first.state.projectiles?.size === 5 && second.state.projectiles?.size === 5, 'three-projectile volley')

  const late = await client.joinOrCreate('ocean', { name: 'Late' })
  rooms.push(late)
  await waitFor(() => late.state?.players?.get(first.sessionId)?.stage === 2, 'late-join growth snapshot')
  assert.equal(late.state.players.get(first.sessionId).health, 300)
  assert.equal(late.state.players.get(first.sessionId).maxHealth, 300)
  assert.ok(Math.abs(late.state.players.get(first.sessionId).scale - 1.6) < 0.0001)
})
