import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { OceanRoom, SHIP_DESTROYED_CODE } from '../src/rooms/ocean/ocean-room.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('lightning and fatal burning are shared with clients without a projectile attacker', { timeout: 20000 }, async (t) => {
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
    }, weather: { wind: config.weather.wind, thunderstorm: { chance: 1 } },
    events: {
      hurricane: { ...config.events.hurricane, count: 0 },
      iceberg: { ...config.events.iceberg, count: 0 },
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
  const target = await client.joinOrCreate('ocean', { name: 'Target' })
  rooms.push(target)
  const observer = await client.joinOrCreate('ocean', { name: 'Observer' })
  rooms.push(observer)
  const room = matchMaker.getLocalRoomById(target.roomId)
  assert.ok(room instanceof OceanRoom)
  const ship = room.state.players.get(target.sessionId)
  const other = room.state.players.get(observer.sessionId)
  assert.ok(ship && other)
  ship.x = 20
  ship.z = 20
  ship.scale = 30
  ship.health = 5
  other.x = -50
  other.z = -50
  const targetStrikes: { x: number, z: number, targetId: string | null }[] = []
  const observerStrikes: { x: number, z: number, targetId: string | null }[] = []
  target.onMessage('lightning_strike', (event) => targetStrikes.push(event))
  observer.onMessage('lightning_strike', (event) => observerStrikes.push(event))
  const deaths: { targetId: string, destruction: string }[] = []
  const projectileHits: unknown[] = []
  observer.onMessage('ship_destroyed', (event) => deaths.push(event))
  observer.onMessage('projectile_hit', (event) => projectileHits.push(event))
  target.onMessage('ship_destroyed', () => {})
  const gameOver = new Promise<string>((resolve) =>
    target.onMessage('game_over', (event: { reason: string }) => resolve(event.reason)))
  const left = new Promise<number>((resolve) => target.onLeave((code) => resolve(code)))

  await waitFor(() => targetStrikes.some((strike) => strike.targetId === target.sessionId) &&
    observer.state.players.get(target.sessionId)?.burning === true, 'lightning and burning', 10000)
  const strike = targetStrikes.find((event) => event.targetId === target.sessionId)!
  await waitFor(() => observerStrikes.some((event) => event.x === strike.x && event.z === strike.z &&
    event.targetId === strike.targetId), 'shared lightning event')
  assert.equal(await gameOver, 'ship_destroyed')
  assert.equal(await left, SHIP_DESTROYED_CODE)
  rooms.splice(rooms.indexOf(target), 1)
  await waitFor(() => deaths.length === 1 && !observer.state.players.has(target.sessionId), 'fire death')
  assert.equal(deaths[0].targetId, target.sessionId)
  assert.ok(['sinking', 'explosion'].includes(deaths[0].destruction))
  assert.deepEqual(projectileHits, [])
})
