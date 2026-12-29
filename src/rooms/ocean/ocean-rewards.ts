import type { GameConfig } from '../../game-config.ts'
import type { CircleObstacle } from '../../game/ship/collision/geometry.ts'
import {
  createGoldDrops, findGoldSpawn, getDeathGoldDropCount,
  type ScatteringCoin,
} from '../../game/world-rewards/gold.ts'
import { GoldCoin, Player, type OceanState } from './state.ts'

interface RewardContext {
  state: InstanceType<typeof OceanState>
  gameConfig: GameConfig
  worldHalfSize: number
  islandCircles: CircleObstacle[]
  regularCoins: Set<string>
  scatteringCoins: Map<string, ScatteringCoin>
  takeNextCoinId: () => number
  nextGoldSpawnAttempt: () => number
  setNextGoldSpawnAttempt: (value: number) => void
}

export function replenishGold(context: RewardContext, now: number): void {
  if (now < context.nextGoldSpawnAttempt()) return
  while (context.regularCoins.size < context.gameConfig.worldRewards.goldCount) {
    const position = findGoldSpawn(
      context.state.players.values(),
      context.worldHalfSize,
      Math.random,
      context.islandCircles,
      context.gameConfig.map.cornerRadiusPercent,
    )
    if (!position) {
      context.setNextGoldSpawnAttempt(now + 1000)
      return
    }
    const coin = new GoldCoin()
    coin.x = position.x
    coin.z = position.z
    const id = String(context.takeNextCoinId())
    context.state.coins.set(id, coin)
    context.regularCoins.add(id)
  }
}

export function addScatteringCoins(context: RewardContext, drops: readonly ScatteringCoin[]): void {
  for (const drop of drops) {
    const coin = new GoldCoin()
    coin.x = drop.startX
    coin.z = drop.startZ
    const id = String(context.takeNextCoinId())
    context.state.coins.set(id, coin)
    context.scatteringCoins.set(id, drop)
  }
}

export function dropGold(context: RewardContext, x: number, z: number): void {
  const { rewardMin, rewardMax } = context.gameConfig.worldRewards.chests
  addScatteringCoins(context, createGoldDrops(
    x,
    z,
    context.worldHalfSize,
    rewardMin,
    rewardMax,
    Math.random,
    context.islandCircles,
    context.gameConfig.map.cornerRadiusPercent,
  ))
}

export function dropPlayerGold(context: RewardContext, player: InstanceType<typeof Player>): void {
  const count = getDeathGoldDropCount(player.gold)
  player.gold = Math.max(0, player.gold - count)
  addScatteringCoins(context, createGoldDrops(
    player.x,
    player.z,
    context.worldHalfSize,
    count,
    count,
    Math.random,
    context.islandCircles,
    context.gameConfig.map.cornerRadiusPercent,
  ))
}
