import { ErrorCode, Room, ServerError, type AuthContext, type Client } from '@colyseus/core'
import { StateView, type Schema } from '@colyseus/schema'
import type { GameConfig } from '../../game-config.ts'
import {
  clampShipPosition, getWindVelocity, readMovement, updateSpeed, type MotionCommand, type MovementInput,
} from '../../game/ship/movement.ts'
import {
  createIcebergSystem, shipCollisionRadius, type IcebergEntity,
} from '../../game/events/icebergs.ts'
import { isShipPositionFree, type CircleObstacle } from '../../game/ship/collision/geometry.ts'
import { moveShips } from '../../game/ship/collision/motion.ts'
import { findFreePosition } from '../../game/ship/collision/position.ts'
import { getShipStage } from '../../game/ship/stages.ts'
import { botMovement, findBotSpawn, randomBotName } from '../../game/bots.ts'
import { createFleetSystem, MAX_MINIONS } from '../../game/fleet/fleet.ts'
import { createDiamondSystem } from '../../game/world-rewards/diamonds.ts'
import { createCombat, hasTargetAhead, type ImpactPosition } from '../../game/weapons/combat.ts'
import { CANNON } from '../../game/weapons/weapons.ts'
import { createWeatherSystem, weatherZoneChanges } from '../../game/weather/weather.ts'
import { createFireSystem } from '../../game/weather/fire.ts'
import { createLightningSystem } from '../../game/weather/lightning.ts'
import { createChestSystem } from '../../game/world-rewards/chests.ts'
import {
  collectGold, createGoldDrops, findGoldSpawn, getDeathGoldDropCount, grantGold, updateGoldDrops,
  type ScatteringCoin,
} from '../../game/world-rewards/gold.ts'
import { generateIslands } from '../../game/world-generation/islands.ts'
import { clampPointToRoundedWorld } from '../../game/world-boundary.ts'
import {
  logPlayerConnected, logPlayerHit, logServerEmpty, logServerPlayerJoined, logWeatherChanged,
} from '../../logging/game-events.ts'
import { Chest, Diamond, GoldCoin, Iceberg, Island, IslandPoint, OceanState, Player, Projectile } from './state.ts'

interface TimedInput {
  movement: MovementInput
  receivedAt: number
}

interface ConnectionData {
  address: string | null
}

type OceanClient = Client<{ auth: ConnectionData }>

export const SHIP_DESTROYED_CODE = 4004
const INTEREST_ENTER_RADIUS = 120
const INTEREST_LEAVE_RADIUS = 140
const LEADERBOARD_INTERVAL_MS = 1000

type InterestEntity = Schema & { x: number, z: number }

function syncInterestMap<T extends InterestEntity>(
  view: StateView,
  entities: Iterable<[string, T]>,
  x: number,
  z: number,
  alwaysVisibleId?: string,
  alwaysVisible?: (entity: T) => boolean,
): void {
  for (const [id, entity] of entities) {
    const visible = view.has(entity)
    const radius = visible ? INTEREST_LEAVE_RADIUS : INTEREST_ENTER_RADIUS
    const dx = entity.x - x
    const dz = entity.z - z
    const inRange = dx * dx + dz * dz <= radius * radius
    if (id === alwaysVisibleId || alwaysVisible?.(entity) || inRange) {
      if (!visible) view.add(entity)
    } else if (visible) {
      view.remove(entity)
    }
  }
}

export class OceanRoom extends Room<{ state: InstanceType<typeof OceanState>, client: OceanClient }> {
  state = new OceanState()
  private movementInputs = new Map<string, TimedInput>()
  private movementSpeeds = new Map<string, number>()
  private slowedUntil = new Map<string, number>()
  private humanPlayers = new Set<string>()
  private bots = new Map<string, number>()
  private botNames = new Map<number, string>()
  private pendingBots = new Map<number, number>()
  private nextBotId = 0
  private nextBotSpawnAttempt = 0
  private combat!: ReturnType<typeof createCombat>
  private fleet!: ReturnType<typeof createFleetSystem<InstanceType<typeof Player>>>
  private diamonds!: ReturnType<typeof createDiamondSystem<InstanceType<typeof Player>, InstanceType<typeof Diamond>>>
  private chests!: ReturnType<typeof createChestSystem>
  private icebergs!: ReturnType<typeof createIcebergSystem>
  private weather!: ReturnType<typeof createWeatherSystem>
  private fire!: ReturnType<typeof createFireSystem>
  private lightning!: ReturnType<typeof createLightningSystem>
  private regularCoins = new Set<string>()
  private islandCircles: CircleObstacle[] = []
  private scatteringCoins = new Map<string, ScatteringCoin>()
  private gameConfig!: GameConfig
  private worldHalfSize!: number
  private nextCoinId = 0
  private nextGoldSpawnAttempt = 0
  private nextLeaderboardUpdate = 0

  onCreate({ gameConfig, debug = false }: { gameConfig: GameConfig, debug?: boolean }): void {
    this.gameConfig = gameConfig
    this.worldHalfSize = gameConfig.map.size / 2
    this.state.worldSize = gameConfig.map.size
    this.state.fleetSettings.basicMinionPriceGold = gameConfig.ships.sailShip.basicMinionPriceGold
    this.state.fleetSettings.minionUpgradePriceDiamonds = gameConfig.ships.sailShip.minionUpgradePriceDiamonds
    this.state.fleetSettings.requiredGold = gameConfig.ships.sailShip.stages.at(-1)!.goldRequired
    this.state.fleetSettings.maxMinions = MAX_MINIONS
    this.state.fleetSettings.maxMinionLevel = gameConfig.ships.sailShip.stages.length
    const generatedMap = generateIslands(gameConfig.map)
    this.state.mapSeed = generatedMap.seed
    for (const [index, generated] of generatedMap.islands.entries()) {
      const island = new Island()
      island.x = generated.x
      island.z = generated.z
      island.radius = generated.radius
      for (const point of generated.points) {
        const vertex = new IslandPoint()
        vertex.x = point.x
        vertex.z = point.z
        island.points.push(vertex)
      }
      this.state.islands.set(String(index), island)
      this.islandCircles.push(generated)
    }
    this.icebergs = createIcebergSystem(
      this.state.icebergs, gameConfig.events.iceberg, () => this.state.players,
      () => this.state.chests.values(), this.worldHalfSize, () => new Iceberg(),
    )
    this.weather = createWeatherSystem(this.state.weather, gameConfig.weather, performance.now(), Math.random, (initial) => {
      const weather = this.state.weather
      logWeatherChanged({
        roomId: this.roomId, initial, seed: weather.seed,
        previousSeed: initial ? null : weather.previousSeed, zoneSize: weather.zoneSize,
        zones: weatherZoneChanges(weather, this.worldHalfSize, initial),
      })
      this.icebergs.rollSpawn()
    }, { hurricane: gameConfig.events.hurricane, worldHalfSize: this.worldHalfSize }, gameConfig.weather.wind)
    this.fire = createFireSystem(this.state.players, (id, health) => this.onFireDamage(id, health))
    this.lightning = createLightningSystem(
      this.state.players, this.state.weather, this.worldHalfSize, (strike, now) => this.onLightningStrike(strike, now),
    )
    this.chests = createChestSystem(
      this.state.chests, () => this.state.players.values(), gameConfig.chests.count,
      gameConfig.chests.respawnSeconds, this.worldHalfSize, () => new Chest(),
      (x, z) => this.dropGold(x, z), Math.random, this.islandCircles, gameConfig.map.cornerRadiusPercent,
    )
    this.fleet = createFleetSystem({
      players: this.state.players,
      createShip: () => new Player(),
      stages: gameConfig.ships.sailShip.stages,
      price: gameConfig.ships.sailShip.basicMinionPriceGold,
      upgradePriceDiamonds: gameConfig.ships.sailShip.minionUpgradePriceDiamonds,
      worldHalfSize: this.worldHalfSize,
      cornerRadiusPercent: gameConfig.map.cornerRadiusPercent,
      chests: () => this.state.chests.values(),
      obstacles: () => this.worldCircles(),
      onSpawn: (id) => { this.movementSpeeds.set(id, 0) },
      onTeleport: (id, ownerId, previous, position) => {
        this.movementSpeeds.set(id, 0)
        this.broadcastNearbyAtPositions(
          'ship_teleported', { targetId: id, ...position }, [previous, position], [ownerId], true,
        )
      },
    })
    this.combat = createCombat(
      this.state.players, this.state.projectiles, () => new Projectile(),
      (attackerId, targetId, remainingHealth, impact) => this.onProjectileHit(attackerId, targetId, remainingHealth, impact),
      this.worldHalfSize,
      this.state.chests, (id, impact) => {
        this.broadcastNearby('projectile_hit', { targetType: 'chest', targetId: id, ...impact }, impact.x, impact.z)
        this.chests.hit(id, performance.now())
      },
      gameConfig.ships.sailShip.stages,
      this.islandCircles,
    )
    this.diamonds = createDiamondSystem({
      diamonds: this.state.diamonds,
      count: gameConfig.worldRewards.diamondCount,
      respawnSeconds: gameConfig.worldRewards.diamondRespawnSeconds,
      worldHalfSize: this.worldHalfSize,
      cornerRadiusPercent: gameConfig.map.cornerRadiusPercent,
      players: () => this.state.players,
      chests: () => this.state.chests.values(),
      circles: () => this.worldCircles(),
      createDiamond: () => new Diamond(),
      isEligibleOwner: (ownerId) => this.hasFullFleet(ownerId),
    })
    this.chests.update(performance.now())
    this.replenishGold(performance.now())
    this.onMessage<unknown>('move', (client, value) => {
      const player = this.state.players.get(client.sessionId)
      if (!player) return
      const movement = readMovement(value)
      if (!movement) {
        this.movementInputs.delete(client.sessionId)
        client.error(ErrorCode.INVALID_PAYLOAD, 'Invalid movement input')
        return
      }
      this.movementInputs.set(client.sessionId, { movement, receivedAt: performance.now() })
    })
    this.onMessage('fire', (client) => {
      const now = performance.now()
      const result = this.combat.fire(client.sessionId, now)
      if (result !== 'fired') client.send('fire_rejected', { reason: result })
      else for (const [id] of this.fleet.members(client.sessionId)) this.combat.fire(id, now)
    })
    this.onMessage('fleet_hire', (client) => {
      client.send('fleet_hire_result', this.fleet.hire(client.sessionId))
    })
    this.onMessage('fleet_upgrade', (client) => {
      client.send('fleet_upgrade_result', this.fleet.upgrade(client.sessionId))
    })
    const getDebugPlayer = (client: OceanClient) => {
      if (!debug) {
        client.send('debug_rejected', { reason: 'disabled' })
        return undefined
      }
      const player = this.state.players.get(client.sessionId)
      if (!player || player.health <= 0) {
        client.send('debug_rejected', { reason: 'no_ship' })
        return undefined
      }
      return player
    }
    this.onMessage('debug_lightning', (client) => {
      const player = getDebugPlayer(client)
      if (!player) return
      this.onLightningStrike({ x: player.x, z: player.z, targetId: client.sessionId }, performance.now())
    })
    const createDebugFleet = (client: OceanClient, fullyUpgraded: boolean) => {
      const player = getDebugPlayer(client)
      if (!player) return
      for (const [id] of this.fleet.members(client.sessionId)) this.removePlayer(id)
      const stages = gameConfig.ships.sailShip.stages
      const finalStage = stages.at(-1)
      if (!finalStage) {
        client.send('debug_rejected', { reason: 'no_space' })
        return
      }
      player.gold = finalStage.goldRequired + gameConfig.ships.sailShip.basicMinionPriceGold * MAX_MINIONS
      player.stage = stages.length - 1
      const ownerStage = getShipStage(finalStage.goldRequired, stages)
      player.scale = ownerStage.scale
      player.maxHealth = ownerStage.maxHealth
      player.health = player.maxHealth
      for (let index = 0; index < MAX_MINIONS; index++) {
        const result = this.fleet.hire(client.sessionId)
        if (!result.ok) {
          client.send('debug_rejected', { reason: result.reason })
          return
        }
      }
      if (fullyUpgraded) {
        for (const [, minion] of this.fleet.members(client.sessionId)) {
          minion.minionLevel = stages.length
          minion.stage = ownerStage.index
          minion.scale = ownerStage.scale
          minion.maxHealth = ownerStage.maxHealth
          minion.health = minion.maxHealth
        }
      }
    }
    this.onMessage('debug_full_fleet', (client) => createDebugFleet(client, false))
    this.onMessage('debug_full_upgraded_fleet', (client) => createDebugFleet(client, true))

    this.onMessage('debug_gold', (client) => {
      const player = getDebugPlayer(client)
      if (!player) return
      if (!Number.isSafeInteger(player.gold + 25)) {
        client.send('debug_rejected', { reason: 'gold_limit' })
        return
      }
      const others = [...this.state.players.values()].filter((other) => other !== player)
      if (!grantGold(
        player, 25, others, this.worldHalfSize, gameConfig.ships.sailShip.stages,
        this.state.chests.values(), this.islandCircles, gameConfig.map.cornerRadiusPercent,
      )) {
        client.send('debug_rejected', { reason: 'no_space' })
      }
    })
    this.onMessage('debug_hurricane', (client) => {
      const player = getDebugPlayer(client)
      if (!player) return
      this.weather.spawnHurricane(player.x, player.z, performance.now())
    })
    this.onMessage('debug_iceberg', (client) => {
      const player = getDebugPlayer(client)
      if (!player) return
      if (!this.icebergs.spawnNear(player.x, player.z)) {
        client.send('debug_rejected', { reason: 'iceberg_no_space' })
      }
    })
    this.onMessage<unknown>('debug_wind', (client, value) => {
      if (!getDebugPlayer(client)) return
      if (typeof value !== 'object' || value === null || !('mode' in value) ||
        (value.mode !== 'calm' && value.mode !== 'max')) {
        client.send('debug_rejected', { reason: 'invalid_wind' })
        return
      }
      this.weather.setDebugWind(value.mode)
    })
    this.onMessage<unknown>('debug_teleport', (client, value) => {
      const player = getDebugPlayer(client)
      if (!player) return
      if (typeof value !== 'object' || value === null || !('direction' in value) ||
        (value.direction !== 'north' && value.direction !== 'south' &&
          value.direction !== 'east' && value.direction !== 'west')) {
        client.send('debug_rejected', { reason: 'invalid_direction' })
        return
      }
      const requestedPosition = {
        x: value.direction === 'east' ? this.worldHalfSize : value.direction === 'west' ? -this.worldHalfSize : 0,
        z: value.direction === 'south' ? this.worldHalfSize : value.direction === 'north' ? -this.worldHalfSize : 0,
      }
      const safePosition = clampPointToRoundedWorld(
        requestedPosition.x, requestedPosition.z, this.worldHalfSize,
        this.gameConfig.map.cornerRadiusPercent, shipCollisionRadius(player.scale),
      )
      const destination = {
        ...safePosition,
        angle: player.angle, scale: player.scale, fleetId: player.fleetId,
      }
      const others = [...this.state.players.values()].filter((other) => other !== player)
      const position = findFreePosition(
        destination, others, this.state.chests.values(), this.worldHalfSize,
        this.worldCircles(), gameConfig.map.cornerRadiusPercent,
      )
      if (!position) {
        client.send('debug_rejected', { reason: 'no_space' })
        return
      }
      const previousPosition = { x: player.x, z: player.z }
      player.x = position.x
      player.z = position.z
      this.movementInputs.delete(client.sessionId)
      this.movementSpeeds.set(client.sessionId, 0)
      this.broadcastNearbyAtPositions(
        'ship_teleported', { targetId: client.sessionId, ...position },
        [previousPosition, position], [client.sessionId], true,
      )
    })
    this.setFixedTimestep(({ dt }) => {
      const now = performance.now()
      this.weather.update(now)
      this.spawnPendingBots(now)
      const inputs = new Map<string, MotionCommand>()
      const windVelocity = getWindVelocity(
        this.state.weather.windDirection, this.state.weather.windSpeedMS, this.gameConfig.ships.sailShip.windResponse,
      )
      const icebergWindVelocity = getWindVelocity(
        this.state.weather.windDirection, this.state.weather.windSpeedMS, 1,
      )
      const botCoins = this.bots.size > 0
        ? [...this.state.coins].filter(([id]) => !this.scatteringCoins.has(id)).map(([, coin]) => coin)
        : []
      this.state.players.forEach((player, id) => {
        const input = this.movementInputs.get(id)
        const movement = player.minionLevel > 0 ? this.fleet.movement(id, now)
          : this.bots.has(id) ? botMovement(player, botCoins, this.state.chests.values())
            : input && now - input.receivedAt < 1000 ? input.movement : { forward: 0, turn: 0 }
        const stage = getShipStage(player.gold, gameConfig.ships.sailShip.stages)
        const previousSpeed = this.movementSpeeds.get(id)
        if (previousSpeed === undefined) throw new Error(`Missing movement speed for player: ${id}`)
        const slowedUntil = this.slowedUntil.get(id) ?? 0
        if (slowedUntil > 0 && now >= slowedUntil) {
          this.slowedUntil.delete(id)
          player.frozen = false
        }
        const maxSpeed = stage.speed * (now < slowedUntil ? 0.5 : 1)
        const cappedSpeed = Math.sign(previousSpeed) * Math.min(Math.abs(previousSpeed), maxSpeed)
        inputs.set(id, {
          movement, speed: updateSpeed(cappedSpeed, movement.forward, maxSpeed, stage.acceleration, stage.deceleration, dt),
          turnSpeed: stage.turnSpeed,
          windVelocity,
        })
      })
      moveShips(
        this.state.players, this.state.chests.values(), inputs, dt, this.worldHalfSize, this.worldCircles(),
        gameConfig.map.cornerRadiusPercent,
      )
      for (const [id, input] of inputs) this.movementSpeeds.set(id, input.speed)
      for (const id of this.bots.keys()) {
        const bot = this.state.players.get(id)
        if (!bot) throw new Error(`Missing bot: ${id}`)
        if (hasTargetAhead(id, bot, this.state.players, this.state.chests.values(), this.islandCircles)) {
          this.combat.fire(id, now)
        }
      }
      this.combat.update(dt)
      this.fire.update(now)
      this.lightning.update(now)
      this.chests.update(now)
      this.icebergs.update(dt, icebergWindVelocity, (playerId, iceberg, normal) =>
        this.onIcebergCollision(playerId, iceberg, normal, now))
      updateGoldDrops(this.state.coins, this.scatteringCoins, dt)
      const collected = collectGold(
        this.state.coins, this.state.players, this.worldHalfSize, gameConfig.ships.sailShip.stages,
        this.state.chests.values(), this.scatteringCoins,
        this.islandCircles,
        (id) => {
          const ship = this.state.players.get(id)
          return ship?.minionLevel ? this.state.players.get(ship.fleetId) : ship
        },
        gameConfig.map.cornerRadiusPercent,
      )
      for (const id of collected) this.regularCoins.delete(id)
      this.replenishGold(now)
      this.diamonds.update(now)
      this.diamonds.collect(now)
      this.updateInterestViews()
      this.updateLeaderboards(now)
    }, 30)
  }

  weatherAt(x: number, z: number): ReadonlyMap<string, number> {
    return this.weather.sampleAt(x, z)
  }

  onAuth(_client: Client, _options: unknown, context: AuthContext): ConnectionData {
    return { address: context.ip ?? null }
  }

  onJoin(client: OceanClient, options: unknown): void {
    if (typeof options !== 'object' || options === null || !('name' in options) ||
      typeof options.name !== 'string' || options.name.trim().length === 0 ||
      options.name.trim().length > 24) {
      throw new ServerError(ErrorCode.INVALID_PAYLOAD, 'Name must contain 1 to 24 characters')
    }
    const player = this.createPlayer(options.name.trim())
    if (!player) throw new ServerError(ErrorCode.APPLICATION_ERROR, 'No free space to spawn a ship')
    player.fleetId = client.sessionId
    this.movementSpeeds.set(client.sessionId, 0)
    this.state.players.set(client.sessionId, player)
    const firstHuman = this.humanPlayers.size === 0
    this.humanPlayers.add(client.sessionId)
    if (firstHuman) logServerPlayerJoined(this.roomId)
    if (firstHuman && this.gameConfig.bots.enabled) {
      for (let slot = 1; slot <= this.gameConfig.bots.count; slot++) this.pendingBots.set(slot, 0)
      this.spawnPendingBots(performance.now())
    }
    client.view = new StateView()
    this.updateClientInterest(client, player)
    logPlayerConnected({
      roomId: this.roomId,
      player: { sessionId: client.sessionId, name: player.name },
      address: client.auth?.address ?? null,
    })
  }

  private createPlayer(name: string, randomSpawn = false): InstanceType<typeof Player> | undefined {
    const player = new Player()
    player.name = name
    player.fleetId = ''
    player.minionLevel = 0
    player.x = randomSpawn ? 0 : (Math.random() - 0.5) * 12
    player.z = randomSpawn ? 0 : (Math.random() - 0.5) * 12
    player.angle = 0
    player.gold = 0
    player.diamonds = 0
    const stage = getShipStage(player.gold, this.gameConfig.ships.sailShip.stages)
    player.stage = stage.index
    player.scale = stage.scale
    player.maxHealth = stage.maxHealth
    player.health = stage.maxHealth
    player.burning = false
    player.frozen = false
    player.weaponId = CANNON.id
    const circles = this.worldCircles()
    const position = randomSpawn
      ? findBotSpawn(
        player, this.state.players.values(), this.state.chests.values(), this.worldHalfSize, Math.random, circles,
        this.gameConfig.map.cornerRadiusPercent,
      )
      : findFreePosition(
        player, this.state.players.values(), this.state.chests.values(), this.worldHalfSize, circles,
        this.gameConfig.map.cornerRadiusPercent,
      )
    if (!position) return undefined
    player.x = position.x
    player.z = position.z
    return player
  }

  private worldCircles(excludeIceberg?: Pick<IcebergEntity, 'x' | 'z' | 'radius'>): CircleObstacle[] {
    return [
      ...this.islandCircles,
      ...[...this.state.icebergs.values()]
        .filter((iceberg) => iceberg !== excludeIceberg)
        .map(({ x, z, radius }) => ({ x, z, radius })),
    ]
  }

  private onIcebergCollision(
    playerId: string, iceberg: IcebergEntity, normal: { x: number, z: number }, now: number,
  ): void {
    const player = this.state.players.get(playerId)
    if (!player || player.health <= 0) return

    const otherPlayers = [...this.state.players.values()].filter((other) => other !== player)
    const chests = [...this.state.chests.values()]
    const otherCircles = this.worldCircles(iceberg)
    const minimumSeparation = iceberg.radius + shipCollisionRadius(player.scale) + 0.25
    const distance = Math.max(0, minimumSeparation - Math.hypot(player.x - iceberg.x, player.z - iceberg.z))
    for (let extraDistance = 0; extraDistance <= 2; extraDistance += 0.5) {
      const destination = {
        x: player.x + normal.x * (distance + extraDistance),
        z: player.z + normal.z * (distance + extraDistance),
        angle: player.angle,
        scale: player.scale,
        fleetId: player.fleetId,
      }
      clampShipPosition(destination, this.worldHalfSize, this.gameConfig.map.cornerRadiusPercent)
      if (Math.hypot(destination.x - iceberg.x, destination.z - iceberg.z) < minimumSeparation) continue
      if (!isShipPositionFree(
        destination, otherPlayers, chests, this.worldHalfSize, otherCircles,
        this.gameConfig.map.cornerRadiusPercent,
      )) continue
      player.x = destination.x
      player.z = destination.z
      break
    }

    if ((this.slowedUntil.get(playerId) ?? 0) <= now) {
      player.health = Math.max(0, player.health - 10)
      this.slowedUntil.set(playerId, now + 5000)
      player.frozen = true
      if (player.health === 0) this.onFireDamage(playerId, player.health)
    }
  }

  private updateInterestViews(): void {
    for (const client of this.clients) {
      const player = this.state.players.get(client.sessionId)
      if (player) this.updateClientInterest(client, player)
    }
  }

  private updateClientInterest(client: OceanClient, player: InstanceType<typeof Player>): void {
    const view = client.view
    if (!view) throw new Error(`Missing StateView for player: ${client.sessionId}`)
    syncInterestMap(view, this.state.players, player.x, player.z, client.sessionId,
      (ship) => ship.minionLevel > 0 && ship.fleetId === client.sessionId)
    syncInterestMap(view, this.state.coins, player.x, player.z)
    syncInterestMap(view, this.state.chests, player.x, player.z)
    syncInterestMap(view, this.state.projectiles, player.x, player.z)
    syncInterestMap(view, this.state.icebergs, player.x, player.z)
    syncInterestMap(view, this.state.diamonds, player.x, player.z, undefined,
      (_diamond) => this.hasFullFleet(client.sessionId),
    )
  }

  private updateLeaderboards(now: number): void {
    if (now < this.nextLeaderboardUpdate) return
    const entries = [...this.state.players].filter(([, player]) => player.minionLevel === 0).map(([id, player]) => ({
      id, name: player.name, gold: player.gold,
    }))
    for (const client of this.clients) client.send('leaderboard_update', entries)
    this.nextLeaderboardUpdate = now + LEADERBOARD_INTERVAL_MS
  }

  private broadcastNearby<T>(
    type: string,
    message: T,
    x: number,
    z: number,
    includedIds: readonly string[] = [],
  ): void {
    this.broadcastNearbyAtPositions(type, message, [{ x, z }], includedIds)
  }

  private broadcastNearbyAtPositions<T>(
    type: string,
    message: T,
    positions: readonly { x: number, z: number }[],
    includedIds: readonly string[] = [],
    afterNextPatch = false,
  ): void {
    const included = new Set(includedIds)
    for (const client of this.clients) {
      const player = this.state.players.get(client.sessionId)
      if (!player) continue
      const nearby = positions.some(({ x, z }) => {
        const dx = player.x - x
        const dz = player.z - z
        return dx * dx + dz * dz <= INTEREST_LEAVE_RADIUS ** 2
      })
      if (included.has(client.sessionId) || nearby) {
        client.send(type, message, { afterNextPatch })
      }
    }
  }

  private spawnPendingBots(now: number): void {
    if (this.humanPlayers.size === 0 || now < this.nextBotSpawnAttempt) return
    for (const [slot, deadline] of this.pendingBots) {
      if (now < deadline) continue
      const name = this.botNames.get(slot) ?? randomBotName(this.gameConfig.bots.botNames)
      const player = this.createPlayer(name, true)
      if (!player) {
        console.error('Unable to find a bot spawn location; retrying in one second')
        this.nextBotSpawnAttempt = now + 1000
        return
      }
      let id: string
      do {
        id = `bot:${this.nextBotId++}`
      } while (this.state.players.has(id))
      player.fleetId = id
      this.movementSpeeds.set(id, 0)
      this.state.players.set(id, player)
      this.bots.set(id, slot)
      this.botNames.set(slot, name)
      this.pendingBots.delete(slot)
    }
  }

  private removeHuman(sessionId: string): void {
    this.humanPlayers.delete(sessionId)
    if (this.humanPlayers.size !== 0) return
    logServerEmpty(this.roomId)
    for (const id of this.bots.keys()) this.removePlayer(id)
    this.bots.clear()
    this.botNames.clear()
    this.pendingBots.clear()
    this.nextBotSpawnAttempt = 0
  }

  onLeave(client: OceanClient): void {
    this.removePlayer(client.sessionId)
    this.removeHuman(client.sessionId)
    client.view?.dispose()
  }

  private removePlayer(sessionId: string): void {
    const ship = this.state.players.get(sessionId)
    if (ship && ship.minionLevel === 0 && ship.fleetId === sessionId) {
      for (const [id] of this.fleet.members(sessionId)) this.removePlayer(id)
    }
    this.combat.removePlayer(sessionId)
    this.fleet.remove(sessionId)
    this.fire.removePlayer(sessionId)
    this.movementInputs.delete(sessionId)
    this.movementSpeeds.delete(sessionId)
    this.slowedUntil.delete(sessionId)
    this.state.players.delete(sessionId)
  }

  private onProjectileHit(attackerId: string, targetId: string, remainingHealth: number, impact: ImpactPosition): void {
    const attacker = this.state.players.get(attackerId)
    const target = this.state.players.get(targetId)
    if (!attacker || !target) throw new Error('Projectile hit references a missing player')
    logPlayerHit({
      roomId: this.roomId,
      attacker: { sessionId: attackerId, name: attacker.name },
      target: { sessionId: targetId, name: target.name },
      remainingHealth,
    })
    this.broadcastNearby('projectile_hit', {
      targetType: 'ship', targetId, ...impact,
      destruction: remainingHealth === 0 ? (Math.random() < 0.5 ? 'sinking' : 'explosion') : null,
      ship: {
        x: target.x, z: target.z, angle: target.angle, scale: target.scale, stage: target.stage,
      },
    }, impact.x, impact.z, [attackerId, targetId, attacker.fleetId, target.fleetId])
    if (remainingHealth !== 0) return
    this.destroyPlayer(targetId)
  }

  private onFireDamage(targetId: string, remainingHealth: number): void {
    const target = this.state.players.get(targetId)
    if (!target) throw new Error('Fire damage references a missing player')
    if (remainingHealth !== 0) return
    this.broadcastNearby('ship_destroyed', {
      targetId,
      destruction: Math.random() < 0.5 ? 'sinking' : 'explosion',
      ship: { x: target.x, z: target.z, angle: target.angle, scale: target.scale, stage: target.stage },
    }, target.x, target.z, [targetId, target.fleetId])
    this.destroyPlayer(targetId)
  }

  private onLightningStrike(strike: { x: number, z: number, targetId: string | null }, now: number): void {
    if (strike.targetId !== null) this.fire.ignite(strike.targetId, now)
    const fleetId = strike.targetId === null ? undefined : this.state.players.get(strike.targetId)?.fleetId
    this.broadcastNearby(
      'lightning_strike', strike, strike.x, strike.z,
      strike.targetId === null ? [] : [strike.targetId, ...(fleetId ? [fleetId] : [])],
    )
  }

  private destroyPlayer(targetId: string): void {
    const target = this.state.players.get(targetId)
    if (!target) throw new Error(`Destroyed player is missing: ${targetId}`)
    this.dropPlayerGold(target)
    if (target.minionLevel > 0) {
      this.removePlayer(targetId)
      return
    }
    const botSlot = this.bots.get(targetId)
    if (botSlot !== undefined) {
      this.removePlayer(targetId)
      this.bots.delete(targetId)
      if (this.humanPlayers.size > 0) {
        this.pendingBots.set(botSlot, performance.now() + this.gameConfig.bots.respawnSeconds * 1000)
      }
      return
    }
    const client = this.clients.get(targetId)
    this.removePlayer(targetId)
    this.removeHuman(targetId)
    if (!client) {
      console.error(`Unable to disconnect destroyed player: ${targetId}`)
      return
    }
    client.send('game_over', { reason: 'ship_destroyed' })
    client.leave(SHIP_DESTROYED_CODE, 'ship_destroyed')
  }

  private hasFullFleet(ownerId: string): boolean {
    const owner = this.state.players.get(ownerId)
    if (!owner || owner.health <= 0 || owner.minionLevel > 0) return false
    if (owner.stage !== this.gameConfig.ships.sailShip.stages.length - 1) return false
    const members = [...this.state.players.values()].filter((ship) =>
      ship.minionLevel > 0 && ship.health > 0 && ship.fleetId === ownerId,
    )
    return members.length === MAX_MINIONS
  }

  private replenishGold(now: number): void {
    if (now < this.nextGoldSpawnAttempt) return
    while (this.regularCoins.size < this.gameConfig.worldRewards.goldCount) {
      const position = findGoldSpawn(
        this.state.players.values(), this.worldHalfSize, Math.random, this.islandCircles,
        this.gameConfig.map.cornerRadiusPercent,
      )
      if (!position) {
        console.error('Unable to find a gold spawn location; retrying in one second')
        this.nextGoldSpawnAttempt = now + 1000
        return
      }
      const coin = new GoldCoin()
      coin.x = position.x
      coin.z = position.z
      const id = String(this.nextCoinId++)
      this.state.coins.set(id, coin)
      this.regularCoins.add(id)
    }
  }

  private dropGold(x: number, z: number): void {
    const { rewardMin, rewardMax } = this.gameConfig.chests
    this.addScatteringCoins(createGoldDrops(
      x, z, this.worldHalfSize, rewardMin, rewardMax, Math.random, this.islandCircles,
      this.gameConfig.map.cornerRadiusPercent,
    ))
  }

  private dropPlayerGold(player: InstanceType<typeof Player>): void {
    const count = getDeathGoldDropCount(player.gold)
    player.gold = Math.max(0, player.gold - count)
    this.addScatteringCoins(createGoldDrops(
      player.x, player.z, this.worldHalfSize, count, count, Math.random, this.islandCircles,
      this.gameConfig.map.cornerRadiusPercent,
    ))
  }

  private addScatteringCoins(drops: readonly ScatteringCoin[]): void {
    for (const drop of drops) {
      const coin = new GoldCoin()
      coin.x = drop.startX
      coin.z = drop.startZ
      const id = String(this.nextCoinId++)
      this.state.coins.set(id, coin)
      this.scatteringCoins.set(id, drop)
    }
  }
}
