import type { GameConfig } from '../../game-config.ts'
import type { Player, OceanState } from './state.ts'
import {
  botMovement, randomBotName, randomBotStrategy,
  type BotStrategy, type BotTarget,
} from '../../game/bots.ts'
import type { MovementInput } from '../../game/ship/movement.ts'

interface BotRoomContext {
  state: InstanceType<typeof OceanState>
  gameConfig: GameConfig
  worldHalfSize: number
  humanPlayers: Set<string>
  bots: Map<string, number>
  botNames: Map<number, string>
  botStrategies: Map<string, BotStrategy>
  pendingBots: Map<number, number>
  nextBotId: () => number
  nextBotSpawnAttempt: () => number
  setNextBotSpawnAttempt: (value: number) => void
  movementSpeeds: Map<string, number>
  createPlayer: (name: string, randomSpawn: boolean) => InstanceType<typeof Player> | undefined
}

export function createOceanBotController(context: BotRoomContext) {
  function spawn(now: number): void {
    if (context.humanPlayers.size === 0 || now < context.nextBotSpawnAttempt()) return
    for (const [slot, deadline] of context.pendingBots) {
      if (now < deadline) continue
      const name = context.botNames.get(slot) ?? randomBotName(context.gameConfig.bots.botNames)
      const player = context.createPlayer(name, true)
      if (!player) {
        context.setNextBotSpawnAttempt(now + 1000)
        return
      }
      let id: string
      do {
        id = `bot:${context.nextBotId()}`
      } while (context.state.players.has(id))
      player.fleetId = id
      context.movementSpeeds.set(id, 0)
      context.state.players.set(id, player)
      context.bots.set(id, slot)
      context.botNames.set(slot, name)
      context.botStrategies.set(id, randomBotStrategy())
      context.pendingBots.delete(slot)
    }
  }

  function movement(
    id: string,
    player: InstanceType<typeof Player>,
    coins: readonly Position[],
    chests: Iterable<Position>,
    rumBottles: Iterable<Position>,
  ): MovementInput {
    if (!context.bots.has(id)) return { forward: 0, turn: 0 }
    const botTargets: BotTarget[] = [...context.state.players].map(([targetId, target]) => ({
      id: targetId,
      x: target.x,
      z: target.z,
      fleetId: target.fleetId,
      health: target.health,
    }))
    return botMovement(
      player,
      coins,
      chests,
      context.botStrategies.get(id) ?? 'collector',
      botTargets,
      player.health < player.maxHealth ? rumBottles : [],
    )
  }

  function removeBot(id: string): void {
    const slot = context.bots.get(id)
    context.bots.delete(id)
    context.botStrategies.delete(id)
    if (slot !== undefined && context.humanPlayers.size > 0) {
      context.pendingBots.set(slot, performance.now() + context.gameConfig.bots.respawnSeconds * 1000)
    }
  }

  function removeAll(): void {
    context.pendingBots.clear()
    context.setNextBotSpawnAttempt(0)
  }

  return { spawn, movement, removeBot, removeAll }
}

interface Position {
  x: number
  z: number
}
