import type { GameConfig } from '../../game-config.ts'
import type { ImpactPosition } from '../../game/weapons/combat.ts'
import { logPlayerHit } from '../../logging/game-events.ts'
import type { OceanState, Player } from './state.ts'
import type { createOceanBotController } from './ocean-bot-controller.ts'
import { broadcastNearby } from './ocean-nearby.ts'

interface NearbyClient {
  sessionId: string
  send(type: string, message: unknown, options?: { afterNextPatch?: boolean }): unknown
  leave(code: number, reason: string): void
}

export interface OceanEventContext {
  state: InstanceType<typeof OceanState>
  roomId: string
  gameConfig: GameConfig
  worldHalfSize: number
  humanPlayers: Set<string>
  bots: Map<string, number>
  botController: ReturnType<typeof createOceanBotController>
  pendingBots: Map<number, number>
  fleet: {
    members(ownerId: string): Iterable<[string, InstanceType<typeof Player>]>
  }
  fire: {
    ignite(id: string, now: number): void
  }
  removePlayer(id: string): void
  removeHuman(id: string): void
  dropPlayerGold(player: InstanceType<typeof Player>): void
  addGoldDrop(x: number, z: number): void
  clients: Iterable<NearbyClient>
  shipDestroyedCode: number
}

export function hasFullFleet(
  state: InstanceType<typeof OceanState>,
  ownerId: string,
  maxMinions: number,
  finalStage: number,
): boolean {
  const owner = state.players.get(ownerId)
  if (!owner || owner.health <= 0 || owner.minionLevel > 0) return false
  if (owner.stage !== finalStage) return false
  const members = [...state.players.values()].filter((ship) =>
    ship.minionLevel > 0 && ship.health > 0 && ship.fleetId === ownerId,
  )
  return members.length === maxMinions
}

export function onProjectileHit(
  context: OceanEventContext,
  attackerId: string,
  targetId: string,
  remainingHealth: number,
  impact: ImpactPosition,
): void {
  const attacker = context.state.players.get(attackerId)
  const target = context.state.players.get(targetId)
  if (!attacker || !target) throw new Error('Projectile hit references a missing player')
  logPlayerHit({
    roomId: context.roomId,
    attacker: { sessionId: attackerId, name: attacker.name },
    target: { sessionId: targetId, name: target.name },
    remainingHealth,
  })
  broadcastNearby(
    context.clients,
    context.state.players,
    'projectile_hit',
    {
      targetType: 'ship', targetId, ...impact,
      destruction: remainingHealth === 0 ? (Math.random() < 0.5 ? 'sinking' : 'explosion') : null,
      ship: {
        x: target.x, z: target.z, angle: target.angle, scale: target.scale,
        stage: target.stage, shipClass: target.shipClass,
      },
    },
    impact.x,
    impact.z,
    [attackerId, targetId, attacker.fleetId, target.fleetId],
  )
  if (remainingHealth !== 0) return
  destroyPlayer(context, targetId)
}

export function onFireDamage(
  context: OceanEventContext,
  targetId: string,
  remainingHealth: number,
): void {
  const target = context.state.players.get(targetId)
  if (!target) throw new Error('Fire damage references a missing player')
  if (remainingHealth !== 0) return
  broadcastNearby(
    context.clients,
    context.state.players,
    'ship_destroyed',
    {
      targetId,
      destruction: Math.random() < 0.5 ? 'sinking' : 'explosion',
      ship: {
        x: target.x, z: target.z, angle: target.angle, scale: target.scale,
        stage: target.stage, shipClass: target.shipClass,
      },
    },
    target.x,
    target.z,
    [targetId, target.fleetId],
  )
  destroyPlayer(context, targetId)
}

export function onLightningStrike(
  context: OceanEventContext,
  strike: { x: number, z: number, targetId: string | null },
  now: number,
): void {
  if (strike.targetId !== null) context.fire.ignite(strike.targetId, now)
  const fleetId = strike.targetId === null
    ? undefined
    : context.state.players.get(strike.targetId)?.fleetId
  broadcastNearby(
    context.clients,
    context.state.players,
    'lightning_strike',
    strike,
    strike.x,
    strike.z,
    strike.targetId === null ? [] : [strike.targetId, ...(fleetId ? [fleetId] : [])],
  )
}

export function destroyPlayer(context: OceanEventContext, targetId: string): void {
  const target = context.state.players.get(targetId)
  if (!target) throw new Error(`Destroyed player is missing: ${targetId}`)
  context.dropPlayerGold(target)
  if (target.minionLevel > 0) {
    context.removePlayer(targetId)
    return
  }
  const botSlot = context.bots.get(targetId)
  if (botSlot !== undefined) {
    context.removePlayer(targetId)
    context.bots.delete(targetId)
    context.botController.removeBot(targetId)
    if (context.humanPlayers.size > 0) {
      context.pendingBots.set(botSlot, performance.now() + context.gameConfig.bots.respawnSeconds * 1000)
    }
    return
  }
  const client = [...context.clients].find((candidate) => candidate.sessionId === targetId)
  context.removePlayer(targetId)
  context.removeHuman(targetId)
  if (!client) return
  client.send('game_over', { reason: 'ship_destroyed' })
  client.leave(context.shipDestroyedCode, 'ship_destroyed')
}
