import assert from 'node:assert/strict'
import test from 'node:test'
import { createCombat, type CombatPlayer, type Projectile } from '../src/game/weapons/combat.ts'
import { loadGameConfig, type ShipStageConfig } from '../src/game-config.ts'

const stages = loadGameConfig(undefined, null).ships.sailShip.stages

function player(x = 0, z = 0): CombatPlayer {
  return { x, z, angle: 0, health: 100, gold: 0, scale: 1, weaponId: 'cannon' }
}

function setup(
  worldHalfSize = 120,
  firingStages: readonly ShipStageConfig[] | ((player: CombatPlayer) => readonly ShipStageConfig[]) = stages,
) {
  const players = new Map<string, CombatPlayer>()
  const projectiles = new Map<string, Projectile>()
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const hits: [string, string, number][] = []
  const chestHits: string[] = []
  const impacts: { x: number; z: number }[] = []
  const combat = createCombat(
    players, projectiles,
    () => ({ ownerId: '', weaponId: '', x: 0, z: 0, angle: 0 }),
    (attacker, target, health, impact) => { hits.push([attacker, target, health]); impacts.push(impact) },
    worldHalfSize,
    chests, (id, impact) => { chestHits.push(id); impacts.push(impact) },
    firingStages,
  )
  return { players, projectiles, chests, hits, chestHits, impacts, combat }
}

function motorBarrageSetup(gold: number) {
  const config = loadGameConfig(undefined, null)
  const game = setup(120, (ship) =>
    ship.shipClass === 'motorBoat' ? config.ships.motorBoat.stages : stages)
  const owner = {
    ...player(), shipClass: 'motorBoat', fleetId: 'owner', minionLevel: 0, weaponId: 'machine-gun', gold,
  }
  game.players.set('owner', owner)
  const addMinion = (id: string, minionLevel: number, health = 100) => {
    game.players.set(id, {
      ...player(), shipClass: 'motorBoat', fleetId: 'owner', minionLevel, weaponId: 'machine-gun', health,
    })
  }
  return { ...game, owner, addMinion }
}

test('impact coordinates identify the first intersection for ships and chests', () => {
  for (const kind of ['ship', 'chest'] as const) {
    const { players, chests, impacts, combat } = setup()
    players.set('owner', player())
    if (kind === 'ship') players.set('target', player(0, -6))
    else chests.set('target', { x: 0, z: -6, hits: 0 })
    combat.fire('owner', 0)
    combat.update(1)
    assert.equal(impacts.length, 1)
    assert.equal(impacts[0].x, 0)
    assert.ok(Math.abs(impacts[0].z - (kind === 'ship' ? -4.1 : -5)) < 1e-10)
  }
})

test('cannon fires from the authoritative position with its own cooldown', () => {
  const { players, projectiles, combat } = setup()
  players.set('a', { ...player(10, 20), angle: Math.PI / 2 })
  players.set('b', player())
  assert.equal(combat.fire('missing', 0), 'unavailable')
  assert.equal(combat.fire('a', 0), 'fired')
  const projectile = projectiles.get('0')
  assert.ok(projectile)
  assert.equal(projectile.ownerId, 'a')
  assert.equal(projectile.weaponId, 'cannon')
  assert.ok(Math.abs(projectile.x - 7.3) < 1e-10)
  assert.ok(Math.abs(projectile.z - 20) < 1e-10)
  assert.equal(combat.fire('a', 499), 'cooldown')
  assert.equal(combat.fire('b', 499), 'fired')
  assert.equal(combat.fire('a', 500), 'fired')
  assert.equal(projectiles.size, 3)
})

test('bot fire rate limits shots to the configured number per second', () => {
  const { players, combat } = setup()
  players.set('bot', player())
  assert.equal(combat.fire('bot', 0, 0.5), 'fired')
  assert.equal(combat.fire('bot', 1999, 0.5), 'cooldown')
  assert.equal(combat.fire('bot', 2000, 0.5), 'fired')
})

test('a projectile hits the nearest chest or player, never both', () => {
  for (const [chestZ, targetZ, expectedChestHits, expectedHealth] of [
    [-6, -12, ['chest'], 100],
    [-12, -6, [], 75],
  ] as const) {
    const { players, chests, chestHits, combat } = setup()
    players.set('owner', player())
    const target = player(0, targetZ)
    players.set('target', target)
    chests.set('chest', { x: 0, z: chestZ, hits: 0 })
    combat.fire('owner', 0)
    combat.update(1)
    assert.deepEqual(chestHits, expectedChestHits)
    assert.equal(target.health, expectedHealth)
  }
})

test('fleet cannonballs ignore allies and damage an enemy beyond them', () => {
  // Arrange
  const { players, projectiles, combat } = setup()
  const owner = { ...player(), fleetId: 'owner' }
  const ally = { ...player(0, -6), fleetId: 'owner' }
  const enemy = { ...player(0, -12), fleetId: 'enemy' }
  players.set('owner', owner)
  players.set('ally', ally)
  players.set('enemy', enemy)

  // Act
  const result = combat.fire('owner', 0)
  combat.update(1)

  // Assert
  assert.equal(result, 'fired')
  assert.equal(ally.health, 100)
  assert.equal(enemy.health, 75)
  assert.equal(projectiles.size, 0)
})

test('minion cannonballs pass through their owner and another allied minion', () => {
  // Arrange
  const { players, projectiles, combat } = setup()
  const minion = { ...player(), fleetId: 'owner', minionLevel: 1 }
  const owner = { ...player(0, -6), fleetId: 'owner' }
  const ally = { ...player(0, -10), fleetId: 'owner', minionLevel: 1 }
  const enemy = { ...player(0, -16), fleetId: 'enemy' }
  players.set('minion', minion)
  players.set('owner', owner)
  players.set('ally', ally)
  players.set('enemy', enemy)

  // Act
  const result = combat.fire('minion', 0)
  combat.update(1)

  // Assert
  assert.equal(result, 'fired')
  assert.equal(owner.health, 100)
  assert.equal(ally.health, 100)
  assert.equal(enemy.health, 75)
  assert.equal(projectiles.size, 0)
})

test('projectiles expire at the configured map boundary without an impact', () => {
  const { players, projectiles, impacts, combat } = setup(20)
  players.set('a', { ...player(18, 0), angle: -Math.PI / 2 })
  combat.fire('a', 0)
  combat.update(1 / 30)
  assert.equal(projectiles.size, 0)
  assert.deepEqual(impacts, [])
})

test('swept collisions hit the closest other ship once, including the muzzle path', () => {
  const { players, projectiles, hits, combat } = setup()
  const owner = player()
  const near = player(0, -4)
  const far = player(0, -8)
  players.set('owner', owner)
  players.set('far', far)
  players.set('near', near)
  combat.fire('owner', 0)
  combat.update(1)
  assert.equal(owner.health, 100)
  assert.equal(near.health, 75)
  assert.equal(far.health, 100)
  assert.deepEqual(hits, [['owner', 'near', 75]])
  assert.equal(projectiles.size, 0)
  combat.update(1)
  assert.equal(near.health, 75)

  near.z = -1
  combat.fire('owner', 500)
  combat.update(0)
  assert.equal(near.health, 50)
})

test('projectiles expire, leave the world and are removed with their owner', () => {
  const { players, projectiles, combat } = setup()
  players.set('a', player())
  combat.fire('a', 0)
  combat.update(1)
  assert.equal(projectiles.get('0')?.z, -26.7)
  combat.update(2)
  assert.equal(projectiles.size, 0)

  const owner = players.get('a')
  assert.ok(owner)
  owner.x = 118
  owner.angle = -Math.PI / 2
  combat.fire('a', 500)
  combat.update(1 / 30)
  assert.equal(projectiles.size, 0)

  owner.x = 0
  combat.fire('a', 1000)
  combat.removePlayer('a')
  assert.equal(projectiles.size, 0)
  assert.equal(combat.fire('a', 1000), 'fired')
  owner.health = 0
  assert.equal(combat.fire('a', 1300), 'unavailable')
})

test('equal-distance targets are chosen deterministically', () => {
  const { players, hits, combat } = setup()
  players.set('owner', player())
  players.set('z', player(0, -6))
  players.set('a', player(0, -6))
  combat.fire('owner', 0)
  combat.update(1)
  assert.deepEqual(hits, [['owner', 'a', 75]])
})

test('grown ships fire a volley and have larger hitboxes', () => {
  const { players, projectiles, hits, combat } = setup()
  const owner = { ...player(), gold: 50, scale: 1.6, health: 300 }
  const target = { ...player(1.5, -12), gold: 50, scale: 1.6, health: 300 }
  players.set('owner', owner)
  players.set('target', target)
  assert.equal(combat.fire('owner', 0), 'fired')
  assert.equal(projectiles.size, 3)
  const positions = [...projectiles.values()].map((shot) => shot.z).sort((a, b) => a - b)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(positions[i] - (-2.7 * 1.6 + i * 0.8)) < 1e-10)
  combat.update(1)
  assert.equal(target.health, 225)
  assert.deepEqual(hits.map((hit) => hit[2]), [275, 250, 225])
  assert.equal(projectiles.size, 0)
})

test('motor boat machine guns fire five shots at 350 ms intervals and cool down after the burst', () => {
  const config = loadGameConfig(undefined, null)
  const { players, projectiles, combat } = setup(120,
    (ship) => ship.shipClass === 'motorBoat' ? config.ships.motorBoat.stages : stages)
  players.set('motor', { ...player(), shipClass: 'motorBoat', weaponId: 'machine-gun' })

  assert.equal(combat.fire('motor', 0), 'fired')
  assert.equal(projectiles.size, 1)
  combat.update(0, 349)
  assert.equal(projectiles.size, 1)
  combat.update(0, 350)
  assert.equal(projectiles.size, 2)
  combat.update(0, 699)
  assert.equal(projectiles.size, 2)
  combat.update(0, 700)
  assert.equal(projectiles.size, 3)
  combat.update(0, 1399)
  assert.equal(projectiles.size, 4)
  combat.update(0, 1400)
  assert.equal(projectiles.size, 5)
  assert.equal(combat.fire('motor', 2999), 'cooldown')
  assert.equal(combat.fire('motor', 3000), 'fired')
  assert.equal(projectiles.size, 6)
})

test('machine gun projectiles travel faster, have half the cannon radius, and deal 5 damage', () => {
  const config = loadGameConfig(undefined, null)
  const firingStages = (ship: CombatPlayer) =>
    ship.shipClass === 'motorBoat' ? config.ships.motorBoat.stages : stages

  const travelling = setup(120, firingStages)
  travelling.players.set('motor', { ...player(), shipClass: 'motorBoat', weaponId: 'machine-gun' })
  assert.equal(travelling.combat.fire('motor', 0), 'fired')
  travelling.combat.update(0.1, 100)
  assert.ok(Math.abs((travelling.projectiles.get('0')?.z ?? 0) - (-6.78)) < 1e-10)

  const hitting = setup(120, firingStages)
  hitting.players.set('motor', { ...player(), shipClass: 'motorBoat', weaponId: 'machine-gun' })
  hitting.players.set('target', player(0, -7.5))
  assert.equal(hitting.combat.fire('motor', 0), 'fired')
  hitting.combat.update(0.1, 100)
  assert.equal(hitting.players.get('target')?.health, 95)

  const grazing = setup(120, firingStages)
  grazing.players.set('motor', { ...player(), shipClass: 'motorBoat', weaponId: 'machine-gun' })
  grazing.players.set('target', player(1.01, -7.5))
  assert.equal(grazing.combat.fire('motor', 0), 'fired')
  grazing.combat.update(0.1, 100)
  assert.equal(grazing.players.get('target')?.health, 100)
})

test('motor boat missile requires affordable gold, preserves stage threshold and deals 75 damage', () => {
  const config = loadGameConfig(undefined, null)
  const players = new Map<string, CombatPlayer>()
  const projectiles = new Map<string, Projectile>()
  const combat = createCombat(
    players,
    projectiles,
    () => ({ ownerId: '', weaponId: '', x: 0, z: 0, angle: 0 }),
    () => {},
    120,
    new Map(),
    () => {},
    (ship) => ship.shipClass === 'motorBoat' ? config.ships.motorBoat.stages : stages,
  )
  const motor = { ...player(), shipClass: 'motorBoat', weaponId: 'machine-gun', gold: 124 }
  players.set('motor', motor)
  assert.equal(combat.fireAlternate('motor', 0), 'insufficient_gold')
  assert.equal(motor.gold, 124)
  assert.equal(projectiles.size, 0)

  motor.gold = 125
  const target = player(0, -10)
  players.set('target', target)
  assert.equal(combat.fireAlternate('motor', 0), 'fired')
  assert.equal(motor.gold, 100)
  assert.equal(projectiles.get('0')?.weaponId, 'missile')
  assert.equal(combat.fireAlternate('motor', 2999), 'cooldown')
  combat.update(0.2, 200)
  assert.equal(target.health, 25)
})

test('missile barrage launches from all living max-level minions and shares the missile cooldown', () => {
  const { owner, projectiles, combat, addMinion } = motorBarrageSetup(200)
  addMinion('maxed-a', 3)
  addMinion('maxed-b', 3)
  addMinion('not-maxed', 2)
  addMinion('dead-maxed', 3, 0)

  assert.equal(combat.fireMissileBarrage('owner', 0), 'fired')
  assert.equal(owner.gold, 150)
  assert.equal(projectiles.size, 2)
  assert.deepEqual([...projectiles.values()].map(({ ownerId, weaponId }) => [ownerId, weaponId]), [
    ['maxed-a', 'missile'],
    ['maxed-b', 'missile'],
  ])
  assert.equal(combat.fireAlternate('owner', 2999), 'cooldown')
  assert.equal(combat.fireAlternate('owner', 3000), 'fired')
  assert.equal(owner.gold, 125)
  assert.equal(projectiles.size, 3)
})

test('missile barrage rejects without max-level minions or enough gold for the complete salvo', () => {
  const noMaxedMinion = motorBarrageSetup(200)
  noMaxedMinion.addMinion('not-maxed', 2)
  assert.equal(noMaxedMinion.combat.fireMissileBarrage('owner', 0), 'unavailable')
  assert.equal(noMaxedMinion.owner.gold, 200)
  assert.equal(noMaxedMinion.projectiles.size, 0)

  const insufficientGold = motorBarrageSetup(149)
  insufficientGold.addMinion('maxed-a', 3)
  insufficientGold.addMinion('maxed-b', 3)
  assert.equal(insufficientGold.combat.fireMissileBarrage('owner', 0), 'insufficient_gold')
  assert.equal(insufficientGold.owner.gold, 149)
  assert.equal(insufficientGold.projectiles.size, 0)
})
