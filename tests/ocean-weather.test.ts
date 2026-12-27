import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { sampleWeatherAt } from '../src/game/weather/weather.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('clients and late joiners receive authoritative weather and updates', async (t) => {
  const logs: string[] = []
  t.mock.method(console, 'info', (message: string) => { logs.push(message) })
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({ ...config, goldCount: 0,
    events: { hurricane: { ...config.events.hurricane, count: 0 } }, chests: { ...config.chests, count: 0 } })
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
  const weatherCount = Object.keys(config.weather).length
  await waitFor(() => first.state?.weather?.weights?.size === weatherCount &&
    second.state?.weather?.weights?.size === weatherCount, 'weather snapshot')
  assert.equal(first.state.weather.zoneSize, 40)
  assert.deepEqual([...first.state.weather.weights], [...second.state.weather.weights])
  assert.equal(first.state.weather.weights.get('sunny'), config.weather.sunny.chance)
  assert.equal(first.state.weather.seed, serverRoom.state.weather.seed)
  assert.equal(second.state.weather.seed, serverRoom.state.weather.seed)
  const initial = logs.map((line) => JSON.parse(line)).find((entry) => entry.event === 'weather.initial')
  assert.ok(initial)
  assert.equal(initial.roomId, first.roomId)
  assert.equal(initial.seed, serverRoom.state.weather.seed)
  assert.equal(initial.zones.length, 49)
  for (const zone of initial.zones) {
    assert.equal(zone.from, null)
    assert.deepEqual([...serverRoom.weatherAt(zone.x, zone.z)], [[zone.to, 1]])
  }
  for (const [x, z] of [[0, 0], [23, -79], [100, 120]]) {
    assert.deepEqual(sampleWeatherAt(first.state.weather, x, z), serverRoom.weatherAt(x, z))
    assert.deepEqual(sampleWeatherAt(second.state.weather, x, z), serverRoom.weatherAt(x, z))
  }

  serverRoom.state.weather.seed = 0xffffffff
  serverRoom.state.weather.previousSeed = 0x80000000
  await waitFor(() => first.state.weather.seed === 0xffffffff && second.state.weather.seed === 0xffffffff &&
    first.state.weather.previousSeed === 0x80000000 && second.state.weather.previousSeed === 0x80000000, 'weather update')
  const late = await client.joinOrCreate('ocean', { name: 'Late' })
  rooms.push(late)
  await waitFor(() => late.state?.weather?.seed === 0xffffffff && late.state.weather.weights.size === weatherCount, 'late weather snapshot')
  assert.deepEqual(sampleWeatherAt(late.state.weather, -63, 24), serverRoom.weatherAt(-63, 24))
})
