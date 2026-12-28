import { ErrorCode, Room, ServerError, type AuthContext, type Client } from '@colyseus/core'
import type { GameConfig } from '../../game-config.ts'
import {
  getWindVelocity, readMovement, updateSpeed, type MotionCommand, type MovementInput,
} from '../../game/ship/movement.ts'
import { moveShips } from '../../game/ship/collision/motion.ts'
import { findFreePosition } from '../../game/ship/collision/position.ts'
import { getShipStage } from '../../game/ship/stages.ts'
import { botMovement, findBotSpawn, randomBotName } from '../../game/bots.ts'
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
import { logPlayerConnected, logPlayerHit, logWeatherChanged } from '../../logging/game-events.ts'
import { Chest, GoldCoin, OceanState, Player, Projectile } from './state.ts'

interface TimedInput {
  movement: MovementInput
  receivedAt: number
}

interface ConnectionData {
  address: string | null
}

type OceanClient = Client<{ auth: ConnectionData }>

export const SHIP_DESTROYED_CODE = 4004

export class OceanRoom extends Room<{ state: InstanceType<typeof OceanState>, client: OceanClient }> {
  state = new OceanState()
  private movementInputs = new Map<string, TimedInput>()
  private movementSpeeds = new Map<string, number>()
  private humanPlayers = new Set<string>()
  private bots = new Map<string, number>()
  private botNames = new Map<number, string>()
  private pendingBots = new Map<number, number>()
  private nextBotId = 0
  private nextBotSpawnAttempt = 0
  private combat!: ReturnType<typeof createCombat>
  private chests!: ReturnType<typeof createChestSystem>
  private weather!: ReturnType<typeof createWeatherSystem>
  private fire!: ReturnType<typeof createFireSystem>
  private lightning!: ReturnType<typeof createLightningSystem>
  private regularCoins = new Set<string>()
  private scatteringCoins = new Map<string, ScatteringCoin>()
  private gameConfig!: GameConfig
  private worldHalfSize!: number
  private nextCoinId = 0
  private nextGoldSpawnAttempt = 0

  onCreate({ gameConfig, debug = false }: { gameConfig: GameConfig, debug?: boolean }): void {
    this.gameConfig = gameConfig
    this.worldHalfSize = gameConfig.mapSize / 2
    this.state.worldSize = gameConfig.mapSize
    this.weather = createWeatherSystem(this.state.weather, gameConfig.weather, performance.now(), Math.random, (initial) => {
      const weather = this.state.weather
      logWeatherChanged({
        roomId: this.roomId, initial, seed: weather.seed,
        previousSeed: initial ? null : weather.previousSeed, zoneSize: weather.zoneSize,
        zones: weatherZoneChanges(weather, this.worldHalfSize, initial),
      })
    }, { hurricane: gameConfig.events.hurricane, worldHalfSize: this.worldHalfSize }, gameConfig.weather.wind)
    this.fire = createFireSystem(this.state.players, (id, health) => this.onFireDamage(id, health))
    this.lightning = createLightningSystem(
      this.state.players, this.state.weather, this.worldHalfSize, (strike, now) => this.onLightningStrike(strike, now),
    )
    this.chests = createChestSystem(
      this.state.chests, () => this.state.players.values(), gameConfig.chests.count,
      gameConfig.chests.respawnSeconds, this.worldHalfSize, () => new Chest(),
      (x, z) => this.dropGold(x, z),
    )
    this.combat = createCombat(
      this.state.players, this.state.projectiles, () => new Projectile(),
      (attackerId, targetId, remainingHealth, impact) => this.onProjectileHit(attackerId, targetId, remainingHealth, impact),
      this.worldHalfSize,
      this.state.chests, (id, impact) => {
        this.broadcast('projectile_hit', { targetType: 'chest', targetId: id, ...impact })
        this.chests.hit(id, performance.now())
      },
      gameConfig.ships.sailShip.stages,
    )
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
      const result = this.combat.fire(client.sessionId, performance.now())
      if (result !== 'fired') client.send('fire_rejected', { reason: result })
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
    this.onMessage('debug_gold', (client) => {
      const player = getDebugPlayer(client)
      if (!player) return
      if (!Number.isSafeInteger(player.gold + 25)) {
        client.send('debug_rejected', { reason: 'gold_limit' })
        return
      }
      const others = [...this.state.players.values()].filter((other) => other !== player)
      if (!grantGold(player, 25, others, this.worldHalfSize, gameConfig.ships.sailShip.stages, this.state.chests.values())) {
        client.send('debug_rejected', { reason: 'no_space' })
      }
    })
    this.onMessage('debug_hurricane', (client) => {
      const player = getDebugPlayer(client)
      if (!player) return
      this.weather.spawnHurricane(player.x, player.z, performance.now())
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
      const limit = this.worldHalfSize - 2 * player.scale
      const destination = {
        x: value.direction === 'east' ? limit : value.direction === 'west' ? -limit : 0,
        z: value.direction === 'south' ? limit : value.direction === 'north' ? -limit : 0,
        angle: player.angle, scale: player.scale,
      }
      const others = [...this.state.players.values()].filter((other) => other !== player)
      const position = findFreePosition(destination, others, this.state.chests.values(), this.worldHalfSize)
      if (!position) {
        client.send('debug_rejected', { reason: 'no_space' })
        return
      }
      player.x = position.x
      player.z = position.z
      this.movementInputs.delete(client.sessionId)
      this.movementSpeeds.set(client.sessionId, 0)
      this.broadcast('ship_teleported', { targetId: client.sessionId, ...position }, { afterNextPatch: true })
    })
    this.setFixedTimestep(({ dt }) => {
      const now = performance.now()
      this.weather.update(now)
      this.spawnPendingBots(now)
      const inputs = new Map<string, MotionCommand>()
      const windVelocity = getWindVelocity(
        this.state.weather.windDirection, this.state.weather.windSpeedMS, this.gameConfig.ships.sailShip.windResponse,
      )
      const botCoins = this.bots.size > 0
        ? [...this.state.coins].filter(([id]) => !this.scatteringCoins.has(id)).map(([, coin]) => coin)
        : []
      this.state.players.forEach((player, id) => {
        const input = this.movementInputs.get(id)
        const movement = this.bots.has(id)
          ? botMovement(player, botCoins, this.state.chests.values())
          : input && now - input.receivedAt < 1000 ? input.movement : { forward: 0, turn: 0 }
        const stage = getShipStage(player.gold, gameConfig.ships.sailShip.stages)
        const previousSpeed = this.movementSpeeds.get(id)
        if (previousSpeed === undefined) throw new Error(`Missing movement speed for player: ${id}`)
        inputs.set(id, {
          movement, speed: updateSpeed(previousSpeed, movement.forward, stage.speed, stage.acceleration, stage.deceleration, dt),
          turnSpeed: stage.turnSpeed,
          windVelocity,
        })
      })
      moveShips(this.state.players, this.state.chests.values(), inputs, dt, this.worldHalfSize)
      for (const [id, input] of inputs) this.movementSpeeds.set(id, input.speed)
      for (const id of this.bots.keys()) {
        const bot = this.state.players.get(id)
        if (!bot) throw new Error(`Missing bot: ${id}`)
        if (hasTargetAhead(id, bot, this.state.players, this.state.chests.values())) this.combat.fire(id, now)
      }
      this.combat.update(dt)
      this.fire.update(now)
      this.lightning.update(now)
      this.chests.update(now)
      updateGoldDrops(this.state.coins, this.scatteringCoins, dt)
      const collected = collectGold(
        this.state.coins, this.state.players, this.worldHalfSize, gameConfig.ships.sailShip.stages,
        this.state.chests.values(), this.scatteringCoins,
      )
      for (const id of collected) this.regularCoins.delete(id)
      this.replenishGold(now)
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
    this.movementSpeeds.set(client.sessionId, 0)
    this.state.players.set(client.sessionId, player)
    const firstHuman = this.humanPlayers.size === 0
    this.humanPlayers.add(client.sessionId)
    if (firstHuman && this.gameConfig.bots.enabled) {
      for (let slot = 1; slot <= this.gameConfig.bots.count; slot++) this.pendingBots.set(slot, 0)
      this.spawnPendingBots(performance.now())
    }
    logPlayerConnected({
      roomId: this.roomId,
      player: { sessionId: client.sessionId, name: player.name },
      address: client.auth?.address ?? null,
    })
  }

  private createPlayer(name: string, randomSpawn = false): InstanceType<typeof Player> | undefined {
    const player = new Player()
    player.name = name
    player.x = randomSpawn ? 0 : (Math.random() - 0.5) * 12
    player.z = randomSpawn ? 0 : (Math.random() - 0.5) * 12
    player.angle = 0
    player.gold = 0
    const stage = getShipStage(player.gold, this.gameConfig.ships.sailShip.stages)
    player.stage = stage.index
    player.scale = stage.scale
    player.maxHealth = stage.maxHealth
    player.health = stage.maxHealth
    player.burning = false
    player.weaponId = CANNON.id
    const position = randomSpawn
      ? findBotSpawn(player, this.state.players.values(), this.state.chests.values(), this.worldHalfSize)
      : findFreePosition(player, this.state.players.values(), this.state.chests.values(), this.worldHalfSize)
    if (!position) return undefined
    player.x = position.x
    player.z = position.z
    return player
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
    for (const id of this.bots.keys()) this.removePlayer(id)
    this.bots.clear()
    this.botNames.clear()
    this.pendingBots.clear()
    this.nextBotSpawnAttempt = 0
  }

  onLeave(client: Client): void {
    this.removePlayer(client.sessionId)
    this.removeHuman(client.sessionId)
  }

  private removePlayer(sessionId: string): void {
    this.combat.removePlayer(sessionId)
    this.fire.removePlayer(sessionId)
    this.movementInputs.delete(sessionId)
    this.movementSpeeds.delete(sessionId)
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
    this.broadcast('projectile_hit', {
      targetType: 'ship', targetId, ...impact,
      destruction: remainingHealth === 0 ? (Math.random() < 0.5 ? 'sinking' : 'explosion') : null,
      ship: {
        x: target.x, z: target.z, angle: target.angle, scale: target.scale, stage: target.stage,
      },
    })
    if (remainingHealth !== 0) return
    this.destroyPlayer(targetId)
  }

  private onFireDamage(targetId: string, remainingHealth: number): void {
    const target = this.state.players.get(targetId)
    if (!target) throw new Error('Fire damage references a missing player')
    if (remainingHealth !== 0) return
    this.broadcast('ship_destroyed', {
      targetId,
      destruction: Math.random() < 0.5 ? 'sinking' : 'explosion',
      ship: { x: target.x, z: target.z, angle: target.angle, scale: target.scale, stage: target.stage },
    })
    this.destroyPlayer(targetId)
  }

  private onLightningStrike(strike: { x: number, z: number, targetId: string | null }, now: number): void {
    if (strike.targetId !== null) this.fire.ignite(strike.targetId, now)
    this.broadcast('lightning_strike', strike)
  }

  private destroyPlayer(targetId: string): void {
    const target = this.state.players.get(targetId)
    if (!target) throw new Error(`Destroyed player is missing: ${targetId}`)
    this.dropPlayerGold(target)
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

  private replenishGold(now: number): void {
    if (now < this.nextGoldSpawnAttempt) return
    while (this.regularCoins.size < this.gameConfig.goldCount) {
      const position = findGoldSpawn(this.state.players.values(), this.worldHalfSize)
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
    this.addScatteringCoins(createGoldDrops(x, z, this.worldHalfSize, rewardMin, rewardMax))
  }

  private dropPlayerGold(player: InstanceType<typeof Player>): void {
    const count = getDeathGoldDropCount(player.gold)
    player.gold = Math.max(0, player.gold - count)
    this.addScatteringCoins(createGoldDrops(
      player.x, player.z, this.worldHalfSize, count, count,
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
