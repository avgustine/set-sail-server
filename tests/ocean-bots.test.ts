import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { Chest, GoldCoin, Player, RumBottle } from '../src/rooms/ocean/state.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('disabled bots do not spawn even when a count is configured', async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, rumBottlesCounts: 0,
      chests: { ...config.worldRewards.chests, count: 0 },
    },
    weather: { wind: config.weather.wind, sunny: { chance: 1 } },
    bots: { ...config.bots, enabled: false, count: 2, respawnSeconds: 0 },
  })
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const room = await client.joinOrCreate('ocean', { name: 'Sailor' })
  t.after(async () => {
    await room.leave()
    await server.gracefullyShutdown(false)
  })
  await waitFor(() => room.state?.players?.size === 1, 'human player')
  await delay(200)
  assert.equal(room.state.players.size, 1)
})

test('bots share the room, respawn after the configured delay and disappear with the last human', async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, rumBottlesCounts: 0,
      chests: { ...config.worldRewards.chests, count: 0 },
    },
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
    bots: { ...config.bots, enabled: true, count: 2, respawnSeconds: 0.8, botNames: ['Ares'] },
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
  let leaderboard: Array<{ id: string, isBot: boolean }> = []
  first.onMessage('leaderboard_update', (entries: typeof leaderboard) => { leaderboard = entries })
  const serverRoom = matchMaker.getLocalRoomById(first.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  await waitFor(() => serverRoom.state.players.size === 3, 'two bots spawned')
  await waitFor(() => leaderboard.some(({ id, isBot }) => id === first.sessionId && !isBot) &&
    leaderboard.filter(({ isBot }) => isBot).length === 2, 'leaderboard participant types')
  const botIds = [...serverRoom.state.players.keys()].filter((id) => id !== first.sessionId)
  assert.equal(botIds.length, 2)
  const botId = botIds[0]!
  serverRoom['botStrategies'].set(botId, 'collector')
  const bot = serverRoom.state.players.get(botId)!
  const otherBot = serverRoom.state.players.get(botIds[1]!)!
  const human = serverRoom.state.players.get(first.sessionId)!
  human.x = human.z = 0
  bot.x = 0
  bot.z = -10
  otherBot.x = 60
  otherBot.z = 60
  await waitFor(() => first.state?.players?.size === 3, 'nearby bots')
  assert.equal(bot.name, 'Ares 🤖')
  assert.equal(first.state.players.get(botId).name, 'Ares 🤖')
  bot.gold = 0
  let destroyedAt = 0
  let respawnedAt = 0
  const deletePlayer = serverRoom.state.players.delete.bind(serverRoom.state.players)
  const setPlayer = serverRoom.state.players.set.bind(serverRoom.state.players)
  t.mock.method(serverRoom.state.players, 'delete', (id: string) => {
    if (id === botId) destroyedAt = performance.now()
    return deletePlayer(id)
  })
  t.mock.method(serverRoom.state.players, 'set', (id: string, player: InstanceType<typeof Player>) => {
    if (id !== botId && player.name === bot.name && respawnedAt === 0) respawnedAt = performance.now()
    return setPlayer(id, player)
  })
  human.x = human.z = 0
  human.angle = 0
  bot.x = 0
  bot.z = -10
  bot.angle = 0
  otherBot.x = otherBot.z = 80
  otherBot.angle = 0

  async function destroy(id: string): Promise<void> {
    for (const health of [75, 50, 25, 0]) {
      first.send('fire')
      await waitFor(() => health === 0
        ? !serverRoom.state.players.has(id)
        : serverRoom.state.players.get(id)?.health === health, `bot health ${health}`)
      if (health !== 0) await delay(320)
    }
  }

  await destroy(botId)
  assert.equal(serverRoom.state.coins.size, 4)
  serverRoom.state.coins.clear()
  serverRoom['scatteringCoins'].clear()
  await delay(200)
  assert.equal(serverRoom.state.players.size, 2)
  await waitFor(() => serverRoom.state.players.size === 3, 'bot respawn')
  const respawnId = [...serverRoom.state.players.keys()].find((id) =>
    id !== first.sessionId && id !== botIds[1])
  assert.ok(respawnId && respawnId !== botId)
  serverRoom['botStrategies'].set(respawnId, 'collector')
  assert.ok(destroyedAt > 0 && respawnedAt - destroyedAt >= 800)
  assert.equal(serverRoom.state.players.get(respawnId)?.name, bot.name)
  const second = await client.joinOrCreate('ocean', { name: 'Second' })
  rooms.push(second)
  const secondHuman = serverRoom.state.players.get(second.sessionId)!
  const respawned = serverRoom.state.players.get(respawnId)!
  respawned.x = secondHuman.x
  respawned.z = secondHuman.z - 10
  await waitFor(() => second.state?.players?.has(respawnId), 'nearby late bot snapshot')
  assert.equal(second.state.players.get(respawnId).name, 'Ares 🤖')
  secondHuman.x = secondHuman.z = -80
  respawned.x = 0
  respawned.z = -10
  respawned.angle = 0
  await destroy(respawnId)
  await first.leave()
  rooms.splice(rooms.indexOf(first), 1)
  await waitFor(() => serverRoom.state.players.size === 2, 'remaining human and bot')
  await second.leave()
  rooms.splice(rooms.indexOf(second), 1)
  await waitFor(() => serverRoom.state.players.size === 0, 'all bots removed')
  await delay(1000)
  assert.equal(serverRoom.state.players.size, 0)
})

test('bots collect coins and shoot ships and chests using the authoritative simulation', async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, rumBottlesCounts: 0,
      chests: { ...config.worldRewards.chests, count: 0 },
    },
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
    bots: { ...config.bots, enabled: true, count: 1, respawnSeconds: 1, fireRatePerSecond: 10 },
  })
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
  const human = serverRoom.state.players.get(room.sessionId)!
  const botEntry = [...serverRoom.state.players].find(([id]) => id !== room.sessionId)
  assert.ok(botEntry)
  const [botId, bot] = botEntry
  const botStrategies = (serverRoom as OceanRoom & { botStrategies: Map<string, 'collector' | 'killer'> }).botStrategies
  botStrategies.set(botId, 'collector')
  bot.x = bot.z = 0
  bot.angle = 0
  human.x = 0
  human.z = -25
  const coin = new GoldCoin()
  coin.x = 0
  coin.z = -8
  serverRoom.state.coins.set('test', coin)
  await waitFor(() => human.health < human.maxHealth, 'bot hitting a ship ahead')
  human.x = human.z = 80
  await waitFor(() => bot.gold === 1 && !serverRoom.state.coins.has('test'), 'bot collecting a coin')

  botStrategies.set(botId, 'collector')
  const chest = new Chest()
  chest.x = bot.x
  chest.z = bot.z - 20
  chest.hits = 0
  serverRoom.state.chests.set('test', chest)
  await waitFor(() => !serverRoom.state.chests.has('test'), 'bot destroying a chest')

  human.x = human.z = 80
  bot.x = bot.z = 0
  bot.angle = 0
  bot.health = bot.maxHealth - 25
  const rumBottle = new RumBottle()
  rumBottle.x = 0
  rumBottle.z = -20
  serverRoom.state.rumBottles.set('test', rumBottle)
  await waitFor(() => bot.health === bot.maxHealth && !serverRoom.state.rumBottles.has('test'),
    'bot collecting a rum bottle and healing itself')
})

test('bots shoot other bots and are removed when the last human is destroyed', async (t) => {
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: { ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 } },
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
    bots: { ...config.bots, enabled: true, count: 2, respawnSeconds: 1 },
  })
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const room = await client.joinOrCreate('ocean', { name: 'Sailor' })
  let connected = true
  const left = new Promise<void>((resolve) => room.onLeave(() => {
    connected = false
    resolve()
  }))
  room.onMessage('projectile_hit', () => {})
  room.onMessage('game_over', () => {})
  t.after(async () => {
    if (connected) await room.leave()
    await server.gracefullyShutdown(false)
  })
  const serverRoom = matchMaker.getLocalRoomById(room.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const human = serverRoom.state.players.get(room.sessionId)!
  const bots = [...serverRoom.state.players].filter(([id]) => id !== room.sessionId).map(([, bot]) => bot)
  assert.equal(bots.length, 2)
  const attacker = bots[0]!
  const target = bots[1]!
  human.x = human.z = 80
  attacker.x = attacker.z = 0
  attacker.angle = 0
  target.x = 0
  target.z = -12
  target.angle = 0
  await waitFor(() => target.health < target.maxHealth, 'bot hitting another bot')
  assert.equal(attacker.health, attacker.maxHealth)

  target.x = target.z = -80
  human.x = 0
  human.z = -12
  human.health = 25
  await Promise.race([
    left,
    delay(5000, undefined, { ref: false }).then(() => { throw new Error('Timed out waiting for human death') }),
  ])
  await waitFor(() => serverRoom.state.players.size === 0, 'bots removed after the last human dies')
  await delay(1100)
  assert.equal(serverRoom.state.players.size, 0)
})
