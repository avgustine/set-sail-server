import { ErrorCode, Room, ServerError, type AuthContext, type Client } from '@colyseus/core'
import type { GameConfig } from '../../game-config.ts'
import { readMovement, type MovementInput } from '../../game/ship/movement.ts'
import { moveShips } from '../../game/ship/collision/motion.ts'
import { findFreePosition } from '../../game/ship/collision/position.ts'
import { aimShip } from '../../game/ship/collision/rotation.ts'
import { getShipStage } from '../../game/ship/stages.ts'
import { createCombat, type ImpactPosition } from '../../game/weapons/combat.ts'
import { CANNON } from '../../game/weapons/weapons.ts'
import { createWeatherSystem, weatherZoneChanges } from '../../game/weather/weather.ts'
import { createChestSystem } from '../../game/world-rewards/chests.ts'
import { collectGold, createGoldDrops, findGoldSpawn, updateGoldDrops, type ScatteringCoin } from '../../game/world-rewards/gold.ts'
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
  private combat!: ReturnType<typeof createCombat>
  private chests!: ReturnType<typeof createChestSystem>
  private weather!: ReturnType<typeof createWeatherSystem>
  private regularCoins = new Set<string>()
  private scatteringCoins = new Map<string, ScatteringCoin>()
  private gameConfig!: GameConfig
  private worldHalfSize!: number
  private nextCoinId = 0
  private nextGoldSpawnAttempt = 0

  onCreate({ gameConfig }: { gameConfig: GameConfig }): void {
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
    })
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
      if (movement.aimAngle !== undefined) {
        aimShip(player, movement.aimAngle, this.state.players.values(), this.state.chests.values(), this.worldHalfSize)
      }
      this.movementInputs.set(client.sessionId, { movement, receivedAt: performance.now() })
    })
    this.onMessage('fire', (client) => {
      const result = this.combat.fire(client.sessionId, performance.now())
      if (result !== 'fired') client.send('fire_rejected', { reason: result })
    })
    this.setFixedTimestep(({ dt }) => {
      const now = performance.now()
      this.weather.update(now)
      const inputs = new Map<string, { movement: MovementInput, speed: number }>()
      this.state.players.forEach((player, id) => {
        const input = this.movementInputs.get(id)
        if (input && now - input.receivedAt < 1000) {
          inputs.set(id, { movement: input.movement, speed: getShipStage(player.gold, gameConfig.ships.sailShip.stages).speed })
        }
      })
      moveShips(this.state.players, this.state.chests.values(), inputs, dt, this.worldHalfSize)
      this.combat.update(dt)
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
    const player = new Player()
    player.name = options.name.trim()
    player.x = (Math.random() - 0.5) * 12
    player.z = (Math.random() - 0.5) * 12
    player.angle = 0
    player.gold = 0
    const stage = getShipStage(player.gold, this.gameConfig.ships.sailShip.stages)
    player.stage = stage.index
    player.scale = stage.scale
    player.maxHealth = stage.maxHealth
    player.health = stage.maxHealth
    player.weaponId = CANNON.id
    const position = findFreePosition(player, this.state.players.values(), this.state.chests.values(), this.worldHalfSize)
    if (!position) throw new ServerError(ErrorCode.APPLICATION_ERROR, 'No free space to spawn a ship')
    player.x = position.x
    player.z = position.z
    this.state.players.set(client.sessionId, player)
    logPlayerConnected({
      roomId: this.roomId,
      player: { sessionId: client.sessionId, name: player.name },
      address: client.auth?.address ?? null,
    })
  }

  onLeave(client: Client): void {
    this.removePlayer(client.sessionId)
  }

  private removePlayer(sessionId: string): void {
    this.combat.removePlayer(sessionId)
    this.movementInputs.delete(sessionId)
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
    const client = this.clients.get(targetId)
    this.removePlayer(targetId)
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
    for (const drop of createGoldDrops(x, z, this.worldHalfSize, rewardMin, rewardMax)) {
      const coin = new GoldCoin()
      coin.x = x
      coin.z = z
      const id = String(this.nextCoinId++)
      this.state.coins.set(id, coin)
      this.scatteringCoins.set(id, drop)
    }
  }
}
