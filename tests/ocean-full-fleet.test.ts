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

test('fleet debug actions create basic and fully upgraded fleets', async (t) => {
  // Arrange
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config,
    map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
    },
    bots: { ...config.bots, enabled: false, count: 0 },
  }, true)
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const room = await client.joinOrCreate('ocean', { name: 'FleetTest' })
  t.after(async () => {
    await room.leave()
    await server.gracefullyShutdown(false)
  })
  const serverRoom = matchMaker.getLocalRoomById(room.roomId)
  if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
  const owner = serverRoom.state.players.get(room.sessionId)
  if (!owner) throw new Error('Missing owner')

  // Act
  room.send('debug_full_fleet')
  await waitFor(() => serverRoom.fleet?.members(room.sessionId).length === 5,
    'five debug minions')
  const basicMinions = serverRoom.fleet.members(room.sessionId)
    .map(([, minion]) => ({ level: minion.minionLevel, stage: minion.stage, health: minion.health }))
  room.send('debug_full_upgraded_fleet')
  await waitFor(() => serverRoom.fleet?.members(room.sessionId).length === 5 &&
    serverRoom.fleet.members(room.sessionId).every(([, minion]) =>
      minion.minionLevel === config.ships.sailShip.stages.length), 'max-level debug fleet')
  const upgradedMinions = serverRoom.fleet.members(room.sessionId)

  // Assert
  assert.equal(owner.stage, 2)
  assert.equal(owner.scale, 1.6)
  assert.equal(owner.maxHealth, 300)
  assert.equal(owner.health, 300)
  assert.equal(owner.gold, 50)
  assert.equal(basicMinions.length, 5)
  assert.ok(basicMinions.every((minion) => minion.level === 1 && minion.stage === 0 && minion.health === 100))
  assert.ok(upgradedMinions.every(([, minion]) => minion.minionLevel === 3 &&
    minion.stage === 2 && minion.scale === 1.6 && minion.health === 300))
})
