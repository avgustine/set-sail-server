import assert from 'node:assert/strict'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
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

test('server configuration sets shared map limits and gold count, not client options', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'set-sail-config-'))
  const file = join(directory, 'game.config.json')
  const localFile = join(directory, 'game.config.local.json')
  t.after(async () => {
    await unlink(localFile)
    await unlink(file)
    await rmdir(directory)
  })
  await writeFile(file, JSON.stringify(loadGameConfig(undefined, null)))
  await writeFile(localFile, JSON.stringify({
    mapSize: 40, goldCount: 3, weather: { wind: { chance: 0 } },
  }))
  const config = loadGameConfig(pathToFileURL(file))
  const server = createGameServer(config)
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const rooms: Awaited<ReturnType<typeof client.joinOrCreate>>[] = []
  t.after(async () => {
    await Promise.all(rooms.map((room) => room.leave()))
    await server.gracefullyShutdown(false)
  })

  const first = await client.joinOrCreate('ocean', {
    name: 'First', gameConfig: { mapSize: 2000, goldCount: 100 },
  })
  rooms.push(first)
  const second = await client.joinOrCreate('ocean', { name: 'Second' })
  rooms.push(second)
  await waitFor(() => first.state?.coins?.size === 3 && second.state?.coins?.size === 3 &&
    first.state?.worldSize === 40 && second.state?.worldSize === 40, 'shared configuration')
  for (const coin of first.state.coins.values()) {
    assert.ok(Math.abs(coin.x) <= 18 && Math.abs(coin.z) <= 18)
  }

  const serverRoom = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const ship = serverRoom.state.players.get(first.sessionId)
  assert.ok(ship)
  ship.x = 17
  ship.z = 0
  first.send('move', { forward: 1, turn: 0, aimAngle: -Math.PI / 2 })
  await waitFor(() => Math.abs(second.state.players.get(first.sessionId)?.x - 18) < 0.001, 'configured ship boundary')
  first.send('move', { forward: 0, turn: 0 })
  assert.equal(serverRoom.state.worldSize, 40)
})

test('local ship stages control growth, movement and volleys on the server', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'set-sail-ship-config-'))
  const file = join(directory, 'game.config.json')
  const localFile = join(directory, 'game.config.local.json')
  t.after(async () => {
    await unlink(localFile)
    await unlink(file)
    await rmdir(directory)
  })
  await writeFile(file, JSON.stringify(loadGameConfig(undefined, null)))
  await writeFile(localFile, JSON.stringify({
    goldCount: 1,
    chests: { count: 0 },
    weather: { wind: { chance: 0 } },
    ships: { sailShip: { windResponse: 0, stages: [
      { goldRequired: 0, speed: 0, cannons: 1 },
      { goldRequired: 1, speed: 30, cannons: 4 },
      { goldRequired: 2, speed: 0, cannons: 2 },
    ] } },
  }))
  const server = createGameServer(loadGameConfig(pathToFileURL(file)))
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const room = await client.joinOrCreate('ocean', { name: 'Sailor' })
  t.after(async () => {
    await room.leave()
    await server.gracefullyShutdown(false)
  })

  const serverRoom = matchMaker.getLocalRoomById(room.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const ship = serverRoom.state.players.get(room.sessionId)
  assert.ok(ship)
  ship.x = ship.z = 0
  const firstCoin = serverRoom.state.coins.values().next().value
  assert.ok(firstCoin)
  firstCoin.x = firstCoin.z = 50
  room.send('move', { forward: 1, turn: 0, aimAngle: 0 })
  await delay(200)
  assert.equal(ship.z, 0)

  firstCoin.x = firstCoin.z = 0
  await waitFor(() => ship.stage === 1, 'configured first threshold')
  assert.equal(ship.gold, 1)
  assert.equal(ship.maxHealth, 200)
  room.send('move', { forward: 1, turn: 0, aimAngle: 0 })
  room.send('fire')
  await waitFor(() => serverRoom.state.projectiles.size === 4, 'configured four-cannon volley')
  await delay(200)
  assert.ok(ship.z < -0.05 && ship.z > -3, `expected gradual acceleration, got z=${ship.z}`)

  const secondCoin = serverRoom.state.coins.values().next().value
  assert.ok(secondCoin)
  secondCoin.x = ship.x
  secondCoin.z = ship.z
  await waitFor(() => ship.stage === 2, 'configured second threshold')
  assert.equal(ship.gold, 2)
  await delay(1000)
  const stoppedAt = ship.z
  await delay(150)
  assert.equal(ship.z, stoppedAt)
})
