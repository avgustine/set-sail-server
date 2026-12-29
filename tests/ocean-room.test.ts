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

test('two clients share authoritative movement and disconnect cleanly', async (t) => {
  const logged: string[] = []
  t.mock.method(console, 'info', (message: string) => { logged.push(message) })
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config,
    map: { ...config.map, islandsCount: 0, landCoverage: 0 },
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

  await assert.rejects(
    client.joinOrCreate('ocean', { name: ' ' }),
    /Name must contain 1 to 24 characters/,
  )
  const first = await client.joinOrCreate('ocean', { name: 'First' })
  rooms.push(first)
  const second = await client.joinOrCreate('ocean', { name: 'Second' })
  rooms.push(second)
  assert.equal(first.roomId, second.roomId)
  const connected = logged.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line))
    .filter((entry) => entry.event === 'player.connected')
  assert.equal(connected.length, 2)
  assert.deepEqual(connected.map((entry) => [entry.event, entry.player.name, entry.player.sessionId, entry.address]), [
    ['player.connected', 'First', first.sessionId, '127.0.0.1'],
    ['player.connected', 'Second', second.sessionId, '127.0.0.1'],
  ])
  assert.ok(connected.every((entry) => entry.roomId === first.roomId))

  const serverRoom = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const firstPlayer = serverRoom.state.players.get(first.sessionId)
  const secondPlayer = serverRoom.state.players.get(second.sessionId)
  assert.ok(firstPlayer && secondPlayer)
  for (const coin of serverRoom.state.coins.values()) {
    coin.x = 65
    coin.z = 65
  }
  await waitFor(() => first.state?.players?.size === 2 && second.state?.players?.size === 2, 'both players')
  assert.equal(first.state.players.get(second.sessionId).name, 'Second')
  assert.equal(second.state.players.get(first.sessionId).name, 'First')

  await waitFor(() => first.state.coins?.size === 50 && second.state.coins?.size === 50, 'shared coins')
  assert.deepEqual([...first.state.coins.keys()].sort(), [...second.state.coins.keys()].sort())
  await waitFor(() => first.state.players.get(first.sessionId)?.burning === false &&
    second.state.players.get(first.sessionId)?.burning === false, 'initial non-burning state')
  firstPlayer.burning = true
  await waitFor(() => first.state.players.get(first.sessionId)?.burning === true &&
    second.state.players.get(first.sessionId)?.burning === true, 'shared burning state')
  firstPlayer.burning = false
  await waitFor(() => first.state.players.get(first.sessionId)?.burning === false &&
    second.state.players.get(first.sessionId)?.burning === false, 'shared extinguished state')
  const initialFirstGold = firstPlayer.gold
  const initialSecondGold = secondPlayer.gold
  const coinId = serverRoom.state.coins.keys().next().value
  assert.ok(coinId !== undefined)
  for (const coin of serverRoom.state.coins.values()) {
    coin.x = 110
    coin.z = 110
  }
  for (const chest of serverRoom.state.chests.values()) {
    chest.x = chest.z = 90
  }
  firstPlayer.x = -101
  secondPlayer.x = -99
  firstPlayer.z = secondPlayer.z = -100
  const coin = serverRoom.state.coins.get(coinId)
  assert.ok(coin)
  coin.x = coin.z = -100
  const firstWins = first.sessionId < second.sessionId
  const firstGold = initialFirstGold + Number(firstWins)
  const secondGold = initialSecondGold + Number(!firstWins)
  await waitFor(() =>
    first.state.players.get(first.sessionId).gold === firstGold &&
    second.state.players.get(second.sessionId).gold === secondGold &&
    !first.state.coins.has(coinId) && !second.state.coins.has(coinId),
  'shared collection and replenishment')
  assert.equal(first.state.players.get(second.sessionId).gold, secondGold)
  assert.equal(second.state.players.get(first.sessionId).gold, firstGold)
  secondPlayer.x = -90
  await waitFor(() => first.state.players.get(second.sessionId).x === -90, 'separated players')

  for (const remainingCoin of serverRoom.state.coins.values()) {
    remainingCoin.x = 110
    remainingCoin.z = 110
  }
  const late = await client.joinOrCreate('ocean', { name: 'Late' })
  rooms.push(late)
  const latePlayer = serverRoom.state.players.get(late.sessionId)
  assert.ok(latePlayer)
  latePlayer.x = -90
  latePlayer.z = -90
  await waitFor(() => late.state?.players?.size === 3, 'late-join nearby snapshot')
  assert.equal(late.state.coins?.size ?? 0, 0)
  assert.equal(late.state.players.get(first.sessionId).gold, firstGold)
  await late.leave()
  rooms.pop()

  const initialZ = second.state.players.get(first.sessionId).z
  first.send('move', { forward: 1, turn: 0, aimAngle: 0 })
  await waitFor(() => second.state.players.get(first.sessionId).z < initialZ - 0.5, 'movement on the other client')
  first.send('move', { forward: 0, turn: 0 })
  await delay(150)
  const coastingZ = second.state.players.get(first.sessionId).z
  await delay(150)
  assert.ok(second.state.players.get(first.sessionId).z < coastingZ)
  await delay(1200)
  const stoppedZ = second.state.players.get(first.sessionId).z
  await delay(150)
  assert.equal(second.state.players.get(first.sessionId).z, stoppedZ)

  const secondInitialX = first.state.players.get(second.sessionId).x
  second.send('move', { forward: 1, turn: 0, aimAngle: Math.PI / 2 })
  await waitFor(() => first.state.players.get(second.sessionId).x < secondInitialX - 0.5, 'second player movement')
  await waitFor(() => Math.abs(first.state.players.get(second.sessionId).angle - Math.PI / 2) < 0.001, 'gradual mouse turn')
  await delay(2500)
  const timedOutX = first.state.players.get(second.sessionId).x
  await delay(200)
  assert.equal(first.state.players.get(second.sessionId).x, timedOutX)

  const error = new Promise<{ code: number, message?: string }>((resolve) => {
    first.onError.once((code, message) => resolve({ code, message }))
  })
  first.send('move', { forward: 1, turn: 0 })
  await waitFor(() => second.state.players.get(first.sessionId).z < stoppedZ - 0.3, 'movement before invalid input')
  first.send('move', { forward: 99, turn: 0 })
  const invalid = await Promise.race([
    error,
    delay(5000, undefined, { ref: false }).then(() => { throw new Error('Timed out waiting for invalid input error') }),
  ])
  assert.match(invalid.message ?? '', /Invalid movement input/)
  await delay(1500)
  const invalidStoppedZ = second.state.players.get(first.sessionId).z
  await delay(150)
  assert.equal(second.state.players.get(first.sessionId).z, invalidStoppedZ)

  second.reconnection.enabled = false
  second.connection.close()
  rooms.pop()
  await waitFor(() => first.state.players.size === 1, 'player disconnection')
  assert.equal(first.state.players.has(second.sessionId), false)
})
