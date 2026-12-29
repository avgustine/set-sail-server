import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import type { HireResult, UpgradeResult } from '../src/game/fleet/fleet.ts'
import { OceanRoom } from '../src/rooms/ocean/ocean-room.ts'
import { GoldCoin, Iceberg } from '../src/rooms/ocean/state.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('fleet hiring is server-authoritative, visible and removed with its owner', async (t) => {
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
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
  })
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const owner = await client.joinOrCreate('ocean', { name: 'Owner' })
  const observer = await client.joinOrCreate('ocean', { name: 'Observer' })
  let ownerConnected = true
  t.after(async () => {
    if (ownerConnected) await owner.leave()
    await observer.leave()
    await server.gracefullyShutdown(false)
  })
  const serverRoom = matchMaker.getLocalRoomById(owner.roomId)
  if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
  const ownerShip = serverRoom.state.players.get(owner.sessionId)
  if (!ownerShip) throw new Error('Missing owner ship')
  const responses: HireResult[] = []
  const leaderboards: Array<Array<{ id: string }>> = []
  owner.onMessage('fleet_hire_result', (response: HireResult) => { responses.push(response) })
  owner.onMessage('leaderboard_update', (entries: Array<{ id: string }>) => { leaderboards.push(entries) })
  observer.onMessage('leaderboard_update', () => {})
  async function hire(): Promise<HireResult> {
    const previousCount = responses.length
    owner.send('fleet_hire')
    await waitFor(() => responses.length > previousCount, 'hire result')
    return responses.at(-1)!
  }

  // Act
  const stageRejected = await hire()
  ownerShip.stage = 2
  ownerShip.scale = 1.6
  ownerShip.health = ownerShip.maxHealth = 300
  ownerShip.gold = 99
  const goldRejected = await hire()
  ownerShip.gold = 300
  const hired = []
  for (let index = 0; index < 5; index++) hired.push(await hire())
  const goldAfterHiring = ownerShip.gold
  ownerShip.gold = 500
  const limitRejected = await hire()
  const goldAfterRejection = ownerShip.gold
  const minionIds = hired.flatMap((result) => result.ok ? [result.minionId] : [])
  await waitFor(() => minionIds.every((id) => owner.state.players?.has(id) && observer.state.players?.has(id)),
    'minions on both clients')
    await waitFor(() => owner.state.fleetSettings?.basicMinionPriceGold === 50 &&
    observer.state.fleetSettings?.maxMinions === 5, 'fleet settings on both clients')
  const fleetSettings = {
      price: owner.state.fleetSettings.basicMinionPriceGold,
    requiredGold: owner.state.fleetSettings.requiredGold,
    maxMinions: owner.state.fleetSettings.maxMinions,
  }
  await waitFor(() => leaderboards.some((entries) => entries.some((entry) => entry.id === observer.sessionId)),
    'leaderboard')
  const fleetShips = minionIds.map((id) => serverRoom.state.players.get(id))
  const latestLeaderboard = leaderboards.at(-1)!
  const firstMinion = fleetShips[0]!
  firstMinion.x = 160
  firstMinion.z = 160
  await waitFor(() => (owner.state.players?.get(minionIds[0]!)?.x ?? 0) > 140, 'owner sees distant minion')
  await owner.leave()
  ownerConnected = false
  await waitFor(() => minionIds.every((id) => !serverRoom.state.players.has(id)), 'fleet removal')

  // Assert
  assert.deepEqual(stageRejected, { ok: false, reason: 'stage_required' })
  assert.deepEqual(goldRejected, { ok: false, reason: 'insufficient_gold' })
  assert.ok(hired.every((result) => result.ok))
  assert.equal(goldAfterHiring, 50)
  assert.deepEqual(limitRejected, { ok: false, reason: 'fleet_full' })
  assert.equal(goldAfterRejection, 500)
  assert.deepEqual(fleetSettings, { price: 50, requiredGold: 50, maxMinions: 5 })
  assert.equal(fleetShips.length, 5)
  assert.ok(fleetShips.every((ship) => ship?.fleetId === owner.sessionId && ship.minionLevel === 1 &&
    ship.stage === 0 && ship.health === 100))
  assert.ok(latestLeaderboard.every((entry) => !minionIds.includes(entry.id)))
  assert.ok(minionIds.every((id) => !serverRoom.state.players.has(id)))
})

test('fleet volleys, gold collection and fire damage use authoritative room rules', async (t) => {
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
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
  })
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const owner = await client.joinOrCreate('ocean', { name: 'Owner' })
  t.after(async () => {
    await owner.leave()
    await server.gracefullyShutdown(false)
  })
  const serverRoom = matchMaker.getLocalRoomById(owner.roomId)
  if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
  const ownerShip = serverRoom.state.players.get(owner.sessionId)
  if (!ownerShip) throw new Error('Missing owner ship')
  ownerShip.x = ownerShip.z = ownerShip.angle = 0
  ownerShip.stage = 2
  ownerShip.scale = 1.6
  ownerShip.health = ownerShip.maxHealth = 300
  ownerShip.gold = 100
  const responses: HireResult[] = []
  const rejections: Array<{ reason: string }> = []
  const destroyed: Array<{ targetId: string }> = []
  const teleports: Array<{ targetId: string, x: number, z: number }> = []
  owner.onMessage('fleet_hire_result', (response: HireResult) => { responses.push(response) })
  owner.onMessage('fire_rejected', (response: { reason: string }) => { rejections.push(response) })
  owner.onMessage('ship_destroyed', (response: { targetId: string }) => { destroyed.push(response) })
  owner.onMessage('ship_teleported', (response: { targetId: string, x: number, z: number }) => { teleports.push(response) })
  owner.onMessage('leaderboard_update', () => {})

  // Act
  owner.send('fleet_hire')
  await waitFor(() => responses.length === 1, 'minion hired')
  const result = responses[0]!
  if (!result.ok) throw new Error(`Unexpected hire rejection: ${result.reason}`)
  const minion = serverRoom.state.players.get(result.minionId)
  if (!minion) throw new Error('Missing minion')
  minion.x = 10
  minion.z = minion.angle = 0
  owner.send('fire')
  owner.send('fire')
  await waitFor(() => serverRoom.state.projectiles.size === 4 && rejections.length > 0, 'fleet volley')
  const shotOwners = [...serverRoom.state.projectiles.values()].map((shot) => shot.ownerId)
  minion.x = 30
  minion.z = 0
  minion.angle = Math.PI / 2
  await waitFor(() => minion.x < 29.5, 'minion following owner')
  const followedX = minion.x
  minion.x = minion.z = 160
  serverRoom['fleet'].movement(result.minionId, performance.now() - 5100)
  await waitFor(() => teleports.some((event) => event.targetId === result.minionId), 'distant minion return')
  const teleport = teleports.find((event) => event.targetId === result.minionId)!
  minion.x = minion.z = 80
  const coin = new GoldCoin()
  coin.x = coin.z = 80
  serverRoom.state.coins.set('fleet-test', coin)
  await waitFor(() => ownerShip.gold === 51 && !serverRoom.state.coins.has('fleet-test'), 'minion collected gold')
  const minionGold = minion.gold
  const minionStage = minion.stage
  const iceberg = new Iceberg()
  iceberg.x = minion.x
  iceberg.z = minion.z
  iceberg.radius = 3
  iceberg.ttlSeconds = 20
  serverRoom.state.icebergs.set('fleet-test', iceberg)
  await waitFor(() => minion.frozen && minion.health === 90, 'minion hit by iceberg')
  const healthAfterIceberg = minion.health
  const frozenAfterIceberg = minion.frozen
  serverRoom.state.icebergs.delete('fleet-test')
  minion.x = minion.z = 160
  minion.health = 5
  serverRoom['fire'].ignite(result.minionId, performance.now() - 1000)
  await waitFor(() => !serverRoom.state.players.has(result.minionId) && destroyed.length === 1, 'minion destroyed')
  const drops = serverRoom.state.coins.size
  await delay(200)
  const shipsAfterDeath = [...serverRoom.state.players.values()].filter((ship) => ship.minionLevel > 0).length

  // Assert
  assert.equal(shotOwners.filter((id) => id === owner.sessionId).length, 3)
  assert.equal(shotOwners.filter((id) => id === result.minionId).length, 1)
  assert.equal(rejections[0]?.reason, 'cooldown')
  assert.ok(followedX < 29.5)
  assert.ok(Math.hypot(teleport.x - ownerShip.x, teleport.z - ownerShip.z) <= 20)
  assert.ok(teleport.z > ownerShip.z)
  assert.equal(minionGold, 0)
  assert.equal(minionStage, 0)
  assert.equal(healthAfterIceberg, 90)
  assert.equal(frozenAfterIceberg, true)
  assert.equal(ownerShip.health, 300)
  assert.equal(drops, 4)
  assert.equal(destroyed[0]?.targetId, result.minionId)
  assert.equal(shipsAfterDeath, 0)
})

test('destroying the owner removes the fleet without dropping extra minion gold', async (t) => {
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
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
  })
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const owner = await client.joinOrCreate('ocean', { name: 'Owner' })
  let connected = true
  owner.onLeave(() => { connected = false })
  owner.onMessage('game_over', () => {})
  owner.onMessage('ship_destroyed', () => {})
  owner.onMessage('leaderboard_update', () => {})
  t.after(async () => {
    if (connected) await owner.leave()
    await server.gracefullyShutdown(false)
  })
  const serverRoom = matchMaker.getLocalRoomById(owner.roomId)
  if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
  const ownerShip = serverRoom.state.players.get(owner.sessionId)
  if (!ownerShip) throw new Error('Missing owner ship')
  ownerShip.stage = 2
  ownerShip.scale = 1.6
  ownerShip.health = ownerShip.maxHealth = 300
  ownerShip.gold = 100
  const responses: HireResult[] = []
  owner.onMessage('fleet_hire_result', (response: HireResult) => { responses.push(response) })

  // Act
  owner.send('fleet_hire')
  await waitFor(() => responses.length === 1, 'minion hired')
  const result = responses[0]!
  if (!result.ok) throw new Error(`Unexpected hire rejection: ${result.reason}`)
  ownerShip.health = 0
  serverRoom['onFireDamage'](owner.sessionId, 0)
  await waitFor(() => !connected && serverRoom.state.players.size === 0, 'owner and fleet removed')
  const dropCount = serverRoom.state.coins.size

  // Assert
  assert.equal(serverRoom.state.players.has(result.minionId), false)
  assert.equal(dropCount, 25)
})

test('configured minion price is synchronized and charged by the server', async (t) => {
  // Arrange
  t.mock.method(console, 'info', () => {})
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config,
    map: { ...config.map, islandsCount: 0, landCoverage: 0 },
      worldRewards: {
        ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
      },
      ships: { ...config.ships, sailShip: { ...config.ships.sailShip, basicMinionPriceGold: 25 } },
    bots: { ...config.bots, enabled: false, count: 0 },
    weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
  })
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const client = new Client(`http://127.0.0.1:${address.port}`)
  const owner = await client.joinOrCreate('ocean', { name: 'Owner' })
  t.after(async () => {
    await owner.leave()
    await server.gracefullyShutdown(false)
  })
  const serverRoom = matchMaker.getLocalRoomById(owner.roomId)
  if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
  const ownerShip = serverRoom.state.players.get(owner.sessionId)
  if (!ownerShip) throw new Error('Missing owner ship')
  ownerShip.stage = 2
  ownerShip.scale = 1.6
  ownerShip.gold = 75
  const responses: HireResult[] = []
  owner.onMessage('fleet_hire_result', (response: HireResult) => { responses.push(response) })
  owner.onMessage('leaderboard_update', () => {})

  // Act
  owner.send('fleet_hire')
    await waitFor(() => responses.length === 1 && owner.state?.fleetSettings?.basicMinionPriceGold === 25,
    'configured hire price')
  const result = responses[0]!
    const displayedPrice = owner.state.fleetSettings.basicMinionPriceGold
  const remainingGold = ownerShip.gold

  // Assert
  assert.equal(result.ok, true)
  assert.equal(displayedPrice, 25)
  assert.equal(remainingGold, 50)
})

test('fleet upgrades sync the class level cap and level minions in hire order', async (t) => {
    // Arrange
    t.mock.method(console, 'info', () => { })
    const config = loadGameConfig(undefined, null)
    const server = createGameServer({
        ...config,
        map: { ...config.map, islandsCount: 0, landCoverage: 0 },
        worldRewards: {
            ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
        },
        bots: { ...config.bots, enabled: false, count: 0 },
        weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
    })
    await listenGameServer(server, 0, '127.0.0.1')
    const address = server.transport.server?.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    const client = new Client(`http://127.0.0.1:${address.port}`)
    const owner = await client.joinOrCreate('ocean', { name: 'Owner' })
    t.after(async () => {
        await owner.leave()
        await server.gracefullyShutdown(false)
    })
    const serverRoom = matchMaker.getLocalRoomById(owner.roomId)
    if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
    const ownerShip = serverRoom.state.players.get(owner.sessionId)
    if (!ownerShip) throw new Error('Missing owner ship')
    ownerShip.stage = 2
    ownerShip.scale = 1.6
    ownerShip.health = ownerShip.maxHealth = 300
    ownerShip.gold = 300
    ownerShip.diamonds = 15
    const hireResults: HireResult[] = []
    const upgradeResults: UpgradeResult[] = []
    owner.onMessage('fleet_hire_result', (result: HireResult) => { hireResults.push(result) })
    owner.onMessage('fleet_upgrade_result', (result: UpgradeResult) => { upgradeResults.push(result) })
    owner.onMessage('leaderboard_update', () => { })

    // Act
    const minionIds: string[] = []
    for (let index = 0; index < 5; index++) {
        const previousCount = hireResults.length
        owner.send('fleet_hire')
        await waitFor(() => hireResults.length > previousCount, 'hire result')
        const result = hireResults.at(-1)!
        if (!result.ok) throw new Error(`Unexpected hire rejection: ${result.reason}`)
        minionIds.push(result.minionId)
    }
    await waitFor(() => owner.state?.fleetSettings?.minionUpgradePriceDiamonds === 5 &&
        owner.state?.fleetSettings?.maxMinionLevel === config.ships.sailShip.stages.length,
        'upgrade settings')
    for (let index = 0; index < 4; index++) {
        const previousCount = upgradeResults.length
        owner.send('fleet_upgrade')
        await waitFor(() => upgradeResults.length > previousCount, 'upgrade result')
    }
    await waitFor(() => minionIds.slice(0, 3).every((id) =>
        owner.state?.players?.get(id)?.minionLevel === 2 && owner.state.players.get(id)?.health === 200),
        'upgraded minion state')
    // Assert
    assert.deepEqual(upgradeResults.slice(0, 2), [
        { ok: true, minionId: minionIds[0], level: 2 },
        { ok: true, minionId: minionIds[1], level: 2 },
    ])
    assert.deepEqual(upgradeResults[2], { ok: true, minionId: minionIds[2], level: 2 })
    assert.deepEqual(upgradeResults[3], { ok: false, reason: 'insufficient_diamonds' })
    assert.equal(ownerShip.diamonds, 0)
    assert.equal(serverRoom.state.players.get(minionIds[0]!)?.stage, 1)
    assert.equal(serverRoom.state.players.get(minionIds[1]!)?.maxHealth, 200)
    assert.equal(serverRoom.state.players.get(minionIds[1]!)?.health, 200)
    assert.equal(owner.state?.players?.get(minionIds[1]!)?.health, 200)
    assert.ok(minionIds.slice(0, 3).every((id) => owner.state?.players?.get(id)?.minionLevel === 2))
    assert.equal(serverRoom['hasFullFleet'](owner.sessionId), true)
})

test('diamonds appear for a full level-one fleet and remain counted after fleet loss', async (t) => {
    t.mock.method(console, 'info', () => { })
    const config = loadGameConfig(undefined, null)
    const server = createGameServer({
        ...config,
        map: { ...config.map, islandsCount: 0, landCoverage: 0 },
        worldRewards: {
            ...config.worldRewards,
            goldCount: 0,
            diamondCount: 2,
            diamondRespawnSeconds: 10,
            chests: { ...config.worldRewards.chests, count: 0 },
        },
        bots: { ...config.bots, enabled: false, count: 0 },
        weather: { wind: { ...config.weather.wind, chance: 0 }, sunny: { chance: 1 } },
    })
    await listenGameServer(server, 0, '127.0.0.1')
    const address = server.transport.server?.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    const client = new Client(`http://127.0.0.1:${address.port}`)
    const owner = await client.joinOrCreate('ocean', { name: 'Owner' })
    t.after(async () => { await owner.leave(); await server.gracefullyShutdown(false) })
    const serverRoom = matchMaker.getLocalRoomById(owner.roomId)
    if (!(serverRoom instanceof OceanRoom)) throw new Error('Missing ocean room')
    const ownerShip = serverRoom.state.players.get(owner.sessionId)
    if (!ownerShip) throw new Error('Missing owner ship')
    ownerShip.stage = 2
    ownerShip.scale = 1.6
    ownerShip.health = ownerShip.maxHealth = 300
    ownerShip.gold = 300
    const results: HireResult[] = []
    owner.onMessage('fleet_hire_result', (result: HireResult) => { results.push(result) })

    for (let index = 0; index < 5; index++) {
        owner.send('fleet_hire')
        await waitFor(() => results.length === index + 1, `minion ${index + 1} hired`)
    }
    await waitFor(() => owner.state.diamonds?.size === 2 && serverRoom.state.diamonds.size === 2,
        'diamonds visible to full fleet')
    for (const diamond of serverRoom.state.diamonds.values()) {
        diamond.x = ownerShip.x
        diamond.z = ownerShip.z
    }
    await waitFor(() => ownerShip.diamonds >= 1, 'diamond collected')
    const diamondsAfterCollection = ownerShip.diamonds
    const minionId = [...serverRoom.state.players].find(([id, ship]) =>
        id !== owner.sessionId && ship.fleetId === owner.sessionId && ship.minionLevel === 1,
    )?.[0]
    if (!minionId) throw new Error('Missing fleet minion')
    serverRoom.state.players.delete(minionId)
    await waitFor(() => serverRoom.state.diamonds.size === 0 && owner.state.diamonds?.size === 0,
        'diamonds hidden after fleet loss')

    assert.equal(diamondsAfterCollection >= 1, true)
    assert.equal(ownerShip.diamonds >= 1, true)
    assert.equal(serverRoom.state.diamonds.size, 0)
})