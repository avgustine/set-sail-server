import { ErrorCode, Room, ServerError, type AuthContext, type Client } from '@colyseus/core'
import { StateView } from '@colyseus/schema'
import { getShipConfig, isShipClass, type GameConfig } from '../../game-config.ts'
import {
  clampShipPosition, getWindVelocity, readMovement, updateSpeed, type MotionCommand, type MovementInput,
} from '../../game/ship/movement.ts'
import {
  createIcebergSystem, shipCollisionRadius, type IcebergEntity,
} from '../../game/events/icebergs.ts'
import { isShipPositionFree, type CircleObstacle } from '../../game/ship/collision/geometry.ts'
import { moveShips } from '../../game/ship/collision/motion.ts'
import { getShipStage } from '../../game/ship/stages.ts'
import { findFreePosition } from '../../game/ship/collision/position.ts'
import { botMovement, type BotStrategy } from '../../game/bots.ts'
import { createOceanBotController } from './ocean-bot-controller.ts'
import {
  hasFullFleet as hasOceanFullFleet,
  onFireDamage,
  onLightningStrike,
  onProjectileHit,
  type OceanEventContext,
} from './ocean-events.ts'
import { broadcastNearby, broadcastNearbyAtPositions } from './ocean-nearby.ts'
import { syncInterestMap } from './ocean-interest.ts'
import { createOceanPlayer, worldCircles } from './ocean-player.ts'
import { createFleetSystem, MAX_MINIONS } from '../../game/fleet/fleet.ts'
import { createDiamondSystem } from '../../game/world-rewards/diamonds.ts'
import { createRumBottleSystem } from '../../game/world-rewards/rum-bottles.ts'
import { createCombat, hasTargetAhead, type ImpactPosition } from '../../game/weapons/combat.ts'
import { createWeatherSystem, weatherZoneChanges } from '../../game/weather/weather.ts'
import { createFireSystem } from '../../game/weather/fire.ts'
import { createLightningSystem } from '../../game/weather/lightning.ts'
import { createChestSystem } from '../../game/world-rewards/chests.ts'
import {
  collectGold, grantGold, updateGoldDrops,
  type ScatteringCoin,
} from '../../game/world-rewards/gold.ts'
import { generateIslands } from '../../game/world-generation/islands.ts'
import { clampPointToRoundedWorld } from '../../game/world-boundary.ts'
import {
  logPlayerConnected, logServerEmpty, logServerPlayerJoined, logWeatherChanged,
} from '../../logging/game-events.ts'
import {
  Chest, Diamond, Iceberg, Island, IslandPoint, OceanState, Player, Projectile, RumBottle, ShipClassSettings,
} from './state.ts'
import { dropGold, dropPlayerGold, replenishGold } from './ocean-rewards.ts'

interface TimedInput {
  movement: MovementInput
  receivedAt: number
}

interface ConnectionData {
  address: string | null
}

type OceanClient = Client<{ auth: ConnectionData }>

export const SHIP_DESTROYED_CODE = 4004
const LEADERBOARD_INTERVAL_MS = 1000

export class OceanRoom extends Room<{ state: InstanceType<typeof OceanState>, client: OceanClient }> {
  state = new OceanState()
  private movementInputs = new Map<string, TimedInput>()
  private movementSpeeds = new Map<string, number>()
  private slowedUntil = new Map<string, number>()
  private humanPlayers = new Set<string>()
  private bots = new Map<string, number>()
  private botNames = new Map<number, string>()
  private botStrategies = new Map<string, BotStrategy>()
  private pendingBots = new Map<number, number>()
  private nextBotId = 0
  private nextBotSpawnAttempt = 0
  private botController!: ReturnType<typeof createOceanBotController>
  private combat!: ReturnType<typeof createCombat>
  private fleet!: ReturnType<typeof createFleetSystem<InstanceType<typeof Player>>>
  private diamonds!: ReturnType<typeof createDiamondSystem<InstanceType<typeof Player>, InstanceType<typeof Diamond>>>
  private rumBottles!: ReturnType<typeof createRumBottleSystem<InstanceType<typeof Player>, InstanceType<typeof RumBottle>>>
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
    this.botController = createOceanBotController({
      state: this.state,
      gameConfig,
      worldHalfSize: this.worldHalfSize,
      humanPlayers: this.humanPlayers,
      bots: this.bots,
      botNames: this.botNames,
      botStrategies: this.botStrategies,
      pendingBots: this.pendingBots,
      nextBotId: () => this.nextBotId++,
      nextBotSpawnAttempt: () => this.nextBotSpawnAttempt,
      setNextBotSpawnAttempt: (value) => { this.nextBotSpawnAttempt = value },
      movementSpeeds: this.movementSpeeds,
      createPlayer: (name, randomSpawn) => createOceanPlayer(name, randomSpawn, this.state, this.gameConfig, this.worldHalfSize, this.islandCircles),
    })
    this.state.worldCornerRadiusPercent = gameConfig.map.cornerRadiusPercent
    this.state.fleetSettings.basicMinionPriceGold = gameConfig.ships.sailShip.basicMinionPriceGold
    this.state.fleetSettings.minionUpgradePriceDiamonds = gameConfig.ships.sailShip.minionUpgradePriceDiamonds
    this.state.fleetSettings.requiredGold = gameConfig.ships.sailShip.stages.at(-1)!.goldRequired
    this.state.fleetSettings.maxMinions = MAX_MINIONS
    this.state.fleetSettings.maxMinionLevel = gameConfig.ships.sailShip.stages.length
    for (const shipClass of ['sailShip', 'motorBoat'] as const) {
      const shipConfig = getShipConfig(gameConfig, shipClass)
      const settings = new ShipClassSettings()
      settings.basicMinionPriceGold = shipConfig.basicMinionPriceGold
      settings.minionUpgradePriceDiamonds = shipConfig.minionUpgradePriceDiamonds
      settings.requiredGold = shipConfig.stages.at(-1)!.goldRequired
      settings.maxMinions = MAX_MINIONS
      settings.maxMinionLevel = shipConfig.stages.length
      this.state.shipClassSettings.set(shipClass, settings)
    }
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
      this.state.chests, () => this.state.players.values(), gameConfig.worldRewards.chests.count,
      gameConfig.worldRewards.chests.respawnSeconds, this.worldHalfSize, () => new Chest(),
      (x, z) => this.dropGold(x, z), Math.random, this.islandCircles, gameConfig.map.cornerRadiusPercent,
    )
    this.fleet = createFleetSystem({
      players: this.state.players,
      createShip: () => new Player(),
      stages: gameConfig.ships.sailShip.stages,
      price: gameConfig.ships.sailShip.basicMinionPriceGold,
      upgradePriceDiamonds: gameConfig.ships.sailShip.minionUpgradePriceDiamonds,
      settingsFor: (ship) => {
        const shipConfig = getShipConfig(gameConfig, ship.shipClass)
        return {
          stages: shipConfig.stages,
          price: shipConfig.basicMinionPriceGold,
          upgradePriceDiamonds: shipConfig.minionUpgradePriceDiamonds,
        }
      },
      worldHalfSize: this.worldHalfSize,
      cornerRadiusPercent: gameConfig.map.cornerRadiusPercent,
      chests: () => this.state.chests.values(),
      obstacles: () => worldCircles(this.state, this.islandCircles),
      onSpawn: (id) => { this.movementSpeeds.set(id, 0) },
      onTeleport: (id, ownerId, previous, position) => {
        this.movementSpeeds.set(id, 0)
        broadcastNearbyAtPositions(this.clients, this.state.players, 'ship_teleported', { targetId: id, ...position }, [previous, position], [ownerId], true)
      },
    })
    this.combat = createCombat(
      this.state.players, this.state.projectiles, () => new Projectile(),
      (attackerId, targetId, remainingHealth, impact) => this.onProjectileHit(attackerId, targetId, remainingHealth, impact),
      this.worldHalfSize,
      this.state.chests, (id, impact) => {
        broadcastNearby(this.clients, this.state.players, 'projectile_hit', { targetType: 'chest', targetId: id, ...impact }, impact.x, impact.z)
        this.chests.hit(id, performance.now())
      },
      (player) => getShipConfig(gameConfig, player.shipClass ?? 'sailShip').stages,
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
      circles: () => worldCircles(this.state, this.islandCircles),
      createDiamond: () => new Diamond(),
      isEligibleOwner: (ownerId) => this.hasFullFleet(ownerId),
    })
    this.rumBottles = createRumBottleSystem({
      bottles: this.state.rumBottles,
      count: gameConfig.worldRewards.rumBottlesCounts,
      restoreHP: gameConfig.worldRewards.rumBottleRestoreHP,
      respawnAfterSeconds: gameConfig.worldRewards.rumBottleRespawnAfterSeconds,
      worldHalfSize: this.worldHalfSize,
      cornerRadiusPercent: gameConfig.map.cornerRadiusPercent,
      players: () => this.state.players,
      chests: () => this.state.chests.values(),
      circles: () => worldCircles(this.state, this.islandCircles),
      createBottle: () => new RumBottle(),
    })
    this.chests.update(performance.now())
    this.rumBottles.update(performance.now())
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
    this.onMessage('alt_weapon1', (client) => {
      const now = performance.now()
      const result = this.combat.fireAlternate(client.sessionId, now)
      if (result !== 'fired') {
        client.send('alt_weapon1_rejected', {
          reason: result, cooldownMs: this.combat.missileCooldownRemaining(client.sessionId, now),
        })
      } else {
        client.send('missile_cooldown_started', {
          durationMs: this.combat.missileCooldownRemaining(client.sessionId, now),
        })
      }
    })
    this.onMessage('missile_barrage', (client) => {
      const now = performance.now()
      const result = this.combat.fireMissileBarrage(client.sessionId, now)
      if (result !== 'fired') {
        client.send('missile_barrage_rejected', {
          reason: result, cooldownMs: this.combat.missileCooldownRemaining(client.sessionId, now),
        })
      } else {
        client.send('missile_cooldown_started', {
          durationMs: this.combat.missileCooldownRemaining(client.sessionId, now),
        })
      }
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
      const shipConfig = getShipConfig(gameConfig, player.shipClass)
      const stages = shipConfig.stages
      const finalStage = stages.at(-1)
      if (!finalStage) {
        client.send('debug_rejected', { reason: 'no_space' })
        return
      }
      player.gold = finalStage.goldRequired + shipConfig.basicMinionPriceGold * MAX_MINIONS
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
        player, 25, others, this.worldHalfSize, getShipConfig(gameConfig, player.shipClass).stages,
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
        worldCircles(this.state, this.islandCircles), gameConfig.map.cornerRadiusPercent,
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
      broadcastNearbyAtPositions(this.clients, this.state.players, 'ship_teleported', { targetId: client.sessionId, ...position }, [previousPosition, position], [client.sessionId], true)
    })
    this.setFixedTimestep(({ dt }) => {
      const now = performance.now()
      this.weather.update(now)
      this.botController.spawn(now)
      const inputs = new Map<string, MotionCommand>()
      const icebergWindVelocity = getWindVelocity(
        this.state.weather.windDirection, this.state.weather.windSpeedMS, 1,
      )
      const botCoins = this.bots.size > 0
        ? [...this.state.coins].filter(([id]) => !this.scatteringCoins.has(id)).map(([, coin]) => coin)
        : []
      const rumBottleTargets = [...this.state.rumBottles.values()]
      this.state.players.forEach((player, id) => {
        const input = this.movementInputs.get(id)
        const minionRumMovement = player.minionLevel > 0 && player.health < player.maxHealth && rumBottleTargets.length > 0
          ? botMovement(player, [], [], 'collector', [], rumBottleTargets)
          : undefined
        const movement = player.minionLevel > 0 ? minionRumMovement ?? this.fleet.movement(id, now)
          : this.bots.has(id)
            ? this.botController.movement(id, player, botCoins, this.state.chests.values(), rumBottleTargets)
            : input && now - input.receivedAt < 1000 ? input.movement : { forward: 0, turn: 0 }
        const shipConfig = getShipConfig(gameConfig, player.shipClass)
        const stage = getShipStage(player.gold, shipConfig.stages)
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
          windVelocity: getWindVelocity(
            this.state.weather.windDirection, this.state.weather.windSpeedMS, shipConfig.windResponse,
          ),
        })
      })
      moveShips(
        this.state.players, this.state.chests.values(), inputs, dt, this.worldHalfSize,
        worldCircles(this.state, this.islandCircles),
        gameConfig.map.cornerRadiusPercent,
      )
      this.rumBottles.update(now)
      this.rumBottles.collect(now)
      for (const [id, input] of inputs) this.movementSpeeds.set(id, input.speed)
      for (const id of this.bots.keys()) {
        const bot = this.state.players.get(id)
        if (!bot) throw new Error(`Missing bot: ${id}`)
        if (hasTargetAhead(id, bot, this.state.players, this.state.chests.values(), this.islandCircles)) {
          this.combat.fire(id, now, gameConfig.bots.fireRatePerSecond)
        }
      }
      this.combat.update(dt, now)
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
        (player) => getShipConfig(gameConfig, player.shipClass ?? 'sailShip').stages,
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
    const shipClass = 'shipClass' in options && options.shipClass !== undefined ? options.shipClass : 'sailShip'
    if (!isShipClass(shipClass)) {
      throw new ServerError(ErrorCode.INVALID_PAYLOAD, 'Unknown ship class')
    }
    const player = createOceanPlayer(
      options.name.trim(), false, this.state, this.gameConfig, this.worldHalfSize, this.islandCircles, shipClass,
    )
    if (!player) throw new ServerError(ErrorCode.APPLICATION_ERROR, 'No free space to spawn a ship')
    player.fleetId = client.sessionId
    this.movementSpeeds.set(client.sessionId, 0)
    this.state.players.set(client.sessionId, player)
    const firstHuman = this.humanPlayers.size === 0
    this.humanPlayers.add(client.sessionId)
    if (firstHuman) logServerPlayerJoined(this.roomId)
    if (firstHuman && this.gameConfig.bots.enabled) {
      for (let slot = 1; slot <= this.gameConfig.bots.count; slot++) this.pendingBots.set(slot, 0)
      this.botController.spawn(performance.now())
    }
    client.view = new StateView()
    this.updateClientInterest(client, player)
    logPlayerConnected({
      roomId: this.roomId,
      player: { sessionId: client.sessionId, name: player.name },
      address: client.auth?.address ?? null,
    })
  }

  private onIcebergCollision(
    playerId: string, iceberg: IcebergEntity, normal: { x: number, z: number }, now: number,
  ): void {
    const player = this.state.players.get(playerId)
    if (!player || player.health <= 0) return

    const otherPlayers = [...this.state.players.values()].filter((other) => other !== player)
    const chests = [...this.state.chests.values()]
    const otherCircles = worldCircles(this.state, this.islandCircles, iceberg)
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
    syncInterestMap(view, this.state.rumBottles, player.x, player.z)
    syncInterestMap(view, this.state.projectiles, player.x, player.z)
    syncInterestMap(view, this.state.icebergs, player.x, player.z)
    syncInterestMap(view, this.state.diamonds, player.x, player.z, undefined,
      (_diamond) => this.hasFullFleet(client.sessionId),
    )
  }

  private updateLeaderboards(now: number): void {
    if (now < this.nextLeaderboardUpdate) return
    const entries = [...this.state.players].filter(([, player]) => player.minionLevel === 0).map(([id, player]) => ({
      id, name: player.name, gold: player.gold, isBot: this.bots.has(id),
    }))
    for (const client of this.clients) client.send('leaderboard_update', entries)
    this.nextLeaderboardUpdate = now + LEADERBOARD_INTERVAL_MS
  }

  private removeHuman(sessionId: string): void {
    this.humanPlayers.delete(sessionId)
    if (this.humanPlayers.size !== 0) return
    logServerEmpty(this.roomId)
    for (const id of this.bots.keys()) this.removePlayer(id)
    this.bots.clear()
    this.botNames.clear()
    this.botStrategies.clear()
    this.pendingBots.clear()
    this.botController.removeAll()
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

  private eventContext(): OceanEventContext {
    return {
      state: this.state,
      roomId: this.roomId,
      gameConfig: this.gameConfig,
      worldHalfSize: this.worldHalfSize,
      humanPlayers: this.humanPlayers,
      bots: this.bots,
      botController: this.botController,
      pendingBots: this.pendingBots,
      fleet: this.fleet,
      fire: this.fire,
      removePlayer: (id) => this.removePlayer(id),
      removeHuman: (id) => this.removeHuman(id),
      dropPlayerGold: (player) => this.dropPlayerGold(player),
      addGoldDrop: (x, z) => this.dropGold(x, z),
      clients: this.clients,
      shipDestroyedCode: SHIP_DESTROYED_CODE,
    }
  }

  private onProjectileHit(attackerId: string, targetId: string, remainingHealth: number, impact: ImpactPosition): void {
    onProjectileHit(this.eventContext(), attackerId, targetId, remainingHealth, impact)
  }

  private onFireDamage(targetId: string, remainingHealth: number): void {
    onFireDamage(this.eventContext(), targetId, remainingHealth)
  }

  private onLightningStrike(strike: { x: number, z: number, targetId: string | null }, now: number): void {
    onLightningStrike(this.eventContext(), strike, now)
  }

  private hasFullFleet(ownerId: string): boolean {
    const owner = this.state.players.get(ownerId)
    return hasOceanFullFleet(
      this.state,
      ownerId,
      MAX_MINIONS,
      getShipConfig(this.gameConfig, owner?.shipClass ?? 'sailShip').stages.length - 1,
    )
  }

  private rewardContext() {
    return {
      state: this.state,
      gameConfig: this.gameConfig,
      worldHalfSize: this.worldHalfSize,
      islandCircles: this.islandCircles,
      regularCoins: this.regularCoins,
      scatteringCoins: this.scatteringCoins,
      takeNextCoinId: () => this.nextCoinId++,
      nextGoldSpawnAttempt: () => this.nextGoldSpawnAttempt,
      setNextGoldSpawnAttempt: (value: number) => { this.nextGoldSpawnAttempt = value },
    }
  }

  private replenishGold(now: number): void {
    replenishGold(this.rewardContext(), now)
  }

  private dropGold(x: number, z: number): void {
    dropGold(this.rewardContext(), x, z)
  }

  private dropPlayerGold(player: InstanceType<typeof Player>): void {
    dropPlayerGold(this.rewardContext(), player)
  }

}
