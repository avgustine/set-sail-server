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

test('clients share chest hits, drops and delayed respawn', { timeout: 20000 }, async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 2,
      chests: { ...config.worldRewards.chests, count: 1, respawnSeconds: 2, rewardMin: 3, rewardMax: 3 },
    },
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
  const attacker = await client.joinOrCreate('ocean', { name: 'Attacker' })
  rooms.push(attacker)
  const observer = await client.joinOrCreate('ocean', { name: 'Observer' })
  rooms.push(observer)
  const attackerHits: { targetType: string; targetId: string; x: number; z: number }[] = []
  const observerHits: typeof attackerHits = []
  attacker.onMessage('projectile_hit', (event: typeof attackerHits[number]) => attackerHits.push(event))
  observer.onMessage('projectile_hit', (event: typeof attackerHits[number]) => observerHits.push(event))
  const serverRoom = matchMaker.getLocalRoomById(attacker.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const ship = serverRoom.state.players.get(attacker.sessionId)
  const other = serverRoom.state.players.get(observer.sessionId)
  assert.ok(ship && other)
  ship.x = -80
  ship.z = -80
  ship.angle = 0
  ship.gold = 0
  other.x = -70
  other.z = -80
  for (const coin of serverRoom.state.coins.values()) coin.x = coin.z = 100
  const chestId = serverRoom.state.chests.keys().next().value
  assert.ok(chestId !== undefined)
  const chest = serverRoom.state.chests.get(chestId)
  assert.ok(chest)
  chest.x = -80
  chest.z = -90
  await waitFor(() => attacker.state?.chests?.has(chestId) && observer.state?.chests?.has(chestId), 'shared chest')

  for (let hits = 1; hits <= 4; hits++) {
    attacker.send('fire')
    await waitFor(() => attacker.state.chests.get(chestId)?.hits === hits &&
      observer.state.chests.get(chestId)?.hits === hits, `chest hit ${hits}`)
    if (hits === 2) {
      const late = await client.joinOrCreate('ocean', { name: 'Late' })
      rooms.push(late)
      const lateShip = serverRoom.state.players.get(late.sessionId)
      assert.ok(lateShip)
      lateShip.x = -70
      lateShip.z = -75
      await waitFor(() => late.state?.chests?.get(chestId)?.hits === 2, 'late-join chest damage')
    }
    await delay(310)
  }
  attacker.send('fire')
  await waitFor(() => !attacker.state.chests.has(chestId) && !observer.state.chests.has(chestId) &&
    attacker.state.coins.size === 3 && observer.state.coins.size === 3, 'chest destruction and nearby gold drops')
  assert.equal(serverRoom.state.coins.size, 5)
  await waitFor(() => attackerHits.length === 5 && observerHits.length === 5, 'shared chest impact events')
  assert.deepEqual(attackerHits, observerHits)
  assert.ok(attackerHits.every((hit) => hit.targetType === 'chest' && hit.targetId === chestId &&
    Number.isFinite(hit.x) && Number.isFinite(hit.z)))
  ship.x = chest.x
  ship.z = chest.z
  await delay(150)
  assert.equal(ship.gold, 0)
  assert.equal(serverRoom.state.chests.size, 0)
  ship.z = -80
  await delay(600)

  const drop = [...serverRoom.state.coins.values()].find((coin) => coin.x !== 100 || coin.z !== 100)
  assert.ok(drop)
  ship.x = drop.x
  ship.z = drop.z
  await waitFor(() => attacker.state.players.get(attacker.sessionId)?.gold > 0 &&
    observer.state.players.get(attacker.sessionId)?.gold > 0, 'authoritative drop collection')
  assert.equal(serverRoom.state.coins.size, 5 - ship.gold)
  const goldFromDrops = ship.gold
  const coinsAfterDrops = serverRoom.state.coins.size
  ship.x = ship.z = 100
  await waitFor(() => ship.gold === goldFromDrops + 2, 'regular gold collection')
  assert.equal(serverRoom.state.coins.size, coinsAfterDrops)
  await waitFor(() => serverRoom.state.chests.size === 1, 'authoritative delayed chest respawn')
  const respawnedChest = [...serverRoom.state.chests.values()][0]!
  ship.x = respawnedChest.x + 8
  ship.z = respawnedChest.z
  other.x = respawnedChest.x + 12
  other.z = respawnedChest.z
  await waitFor(() => attacker.state.chests.size === 1 && observer.state.chests.size === 1,
    'nearby delayed chest respawn')
  assert.equal(attacker.state.chests.has(chestId), false)
  assert.equal([...attacker.state.chests.values()][0].hits, 0)
})
