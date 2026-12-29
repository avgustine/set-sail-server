import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { matchMaker } from '@colyseus/core'
import { Client } from '@colyseus/sdk'
import { loadGameConfig } from '../src/game-config.ts'
import { OceanRoom, SHIP_DESTROYED_CODE } from '../src/rooms/ocean/ocean-room.ts'
import { createGameServer, listenGameServer } from '../src/server.ts'

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

test('clients share projectiles and health, and a destroyed ship leaves the room', { timeout: 20000 }, async (t) => {
  const logged: string[] = []
  t.mock.method(console, 'info', (message: string) => { logged.push(message) })
  const config = loadGameConfig(undefined, null)
  const server = createGameServer({
    ...config, map: { ...config.map, islandsCount: 0, landCoverage: 0 },
    worldRewards: {
      ...config.worldRewards, goldCount: 0, chests: { ...config.worldRewards.chests, count: 0 },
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
  const target = await client.joinOrCreate('ocean', { name: 'Target' })
  rooms.push(target)
  type Hit = {
    targetType: string; targetId: string; x: number; z: number
    destruction: 'sinking' | 'explosion' | null
    ship: { x: number; z: number; angle: number; scale: number; stage: number }
  }
  const attackerHits: Hit[] = []
  const targetHits: Hit[] = []
  attacker.onMessage('projectile_hit', (event: Hit) => attackerHits.push(event))
  target.onMessage('projectile_hit', (event: Hit) => targetHits.push(event))
  const serverRoom = matchMaker.getLocalRoomById(attacker.roomId)
  assert.ok(serverRoom instanceof OceanRoom)
  const attackerShip = serverRoom.state.players.get(attacker.sessionId)
  const targetShip = serverRoom.state.players.get(target.sessionId)
  assert.ok(attackerShip && targetShip)
  attackerShip.x = targetShip.x = -80
  attackerShip.z = -80
  attackerShip.angle = 0
  targetShip.z = -110
  targetShip.gold = 15
  await waitFor(() => attacker.state.players?.size === 2 && target.state.players?.size === 2, 'combat players')
  assert.equal(target.state.players.get(attacker.sessionId).health, 100)
  assert.equal(attacker.state.players.get(attacker.sessionId).weaponId, 'cannon')

  const rejected = new Promise<string>((resolve) => {
    attacker.onMessage('fire_rejected', (message: { reason: string }) => resolve(message.reason))
  })
  attacker.send('fire', { damage: 9999, x: 0, z: 0 })
  attacker.send('fire')
  assert.equal(await rejected, 'cooldown')
  await waitFor(() => attacker.state.projectiles?.size === 1 && target.state.projectiles?.size === 1, 'shared projectile')
  const projectileId = [...attacker.state.projectiles.keys()][0]
  assert.ok(projectileId !== undefined)
  const projectile = attacker.state.projectiles.get(projectileId)
  assert.equal(projectile.ownerId, attacker.sessionId)
  assert.equal(projectile.weaponId, 'cannon')
  const firstZ = projectile.z
  await waitFor(() => attacker.state.projectiles.get(projectileId)?.z < firstZ - 0.5, 'projectile movement')

  const late = await client.joinOrCreate('ocean', { name: 'Late' })
  rooms.push(late)
  const latePlayer = serverRoom.state.players.get(late.sessionId)
  assert.ok(latePlayer)
  latePlayer.x = attackerShip.x + 20
  latePlayer.z = attackerShip.z
  await waitFor(() => late.state?.projectiles?.has(projectileId), 'late-join projectile snapshot')
  await waitFor(() => attacker.state.players.get(target.sessionId)?.health === 75 &&
    target.state.players.get(target.sessionId)?.health === 75 &&
    late.state.players.get(target.sessionId)?.health === 75, 'shared damage')
  assert.equal(attacker.state.players.get(attacker.sessionId).health, 100)

  targetShip.z = -91
  const gameOver = new Promise<string>((resolve) => {
    target.onMessage('game_over', (message: { reason: string }) => resolve(message.reason))
  })
  const left = new Promise<number>((resolve) => target.onLeave((code) => resolve(code)))
  for (const health of [50, 25]) {
    attacker.send('fire')
    await waitFor(() => attacker.state.players.get(target.sessionId)?.health === health, `health ${health}`)
    await delay(310)
  }
  target.send('fire')
  await waitFor(() => [...attacker.state.projectiles.values()]
    .some((shot) => shot.ownerId === target.sessionId), 'target projectile')
  attacker.send('fire')
  assert.equal(await gameOver, 'ship_destroyed')
  assert.equal(await left, SHIP_DESTROYED_CODE)
  await waitFor(() => attackerHits.length === 4 && targetHits.length === 4, 'shared impact events')
  assert.deepEqual(attackerHits, targetHits)
  assert.ok(attackerHits.every((hit) => hit.targetType === 'ship' && hit.targetId === target.sessionId &&
    Number.isFinite(hit.x) && Number.isFinite(hit.z) && hit.ship.stage === 0))
  assert.ok(attackerHits.slice(0, 3).every((hit) => hit.destruction === null))
  assert.ok(['sinking', 'explosion'].includes(attackerHits[3].destruction!))
  rooms.splice(rooms.indexOf(target), 1)
  await waitFor(() => !attacker.state.players.has(target.sessionId), 'destroyed player removal')
  assert.equal(serverRoom.state.players.has(target.sessionId), false)
  await waitFor(() => attacker.state.coins?.size === 8 && late.state.coins?.size === 8, 'shared death gold')
  assert.equal(serverRoom.state.coins.size, 8)
  assert.ok([...serverRoom.state.projectiles.values()].every((shot) => shot.ownerId !== target.sessionId))
  const hits = logged.filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === 'player.hit')
  assert.deepEqual(hits.map((entry) => entry.remainingHealth), [75, 50, 25, 0])
  assert.ok(hits.every((entry) => entry.attacker.sessionId === attacker.sessionId &&
    entry.target.sessionId === target.sessionId))

  const lateShip = serverRoom.state.players.get(late.sessionId)
  assert.ok(lateShip)
  lateShip.x = 80
  lateShip.z = 80
  lateShip.angle = 0
  late.send('move', { forward: 0, turn: 0, aimAngle: Math.PI / 2 })
  await waitFor(() => Math.abs(lateShip.angle - Math.PI / 2) < 0.001, 'gradual aim before firing')
  late.send('fire')
  await waitFor(() => [...late.state.projectiles.values()]
    .some((shot) => shot.ownerId === late.sessionId), 'departing player projectile')
  const lateProjectile = [...late.state.projectiles.values()].find((shot) => shot.ownerId === late.sessionId)
  assert.ok(Math.abs(lateProjectile.angle - Math.PI / 2) < 0.001)
  await late.leave()
  rooms.splice(rooms.indexOf(late), 1)
  await waitFor(() => [...attacker.state.projectiles.values()]
    .every((shot) => shot.ownerId !== late.sessionId), 'departing player projectile removal')
})
