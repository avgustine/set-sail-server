import { getShipConfig, type GameConfig, type ShipClass } from '../../game-config.ts'
import { CANNON, MACHINE_GUN } from '../../game/weapons/weapons.ts'
import { getShipStage } from '../../game/ship/stages.ts'
import { findBotSpawn } from '../../game/bots.ts'
import { findFreePosition } from '../../game/ship/collision/position.ts'
import { isShipPositionFree, type CircleObstacle } from '../../game/ship/collision/geometry.ts'
import type { IcebergEntity } from '../../game/events/icebergs.ts'
import { shipCollisionRadius } from '../../game/events/icebergs.ts'
import { Player, type OceanState } from './state.ts'

export function worldCircles(
  state: InstanceType<typeof OceanState>,
  islandCircles: readonly CircleObstacle[],
  excludeIceberg?: Pick<IcebergEntity, 'x' | 'z' | 'radius'>,
): CircleObstacle[] {
  return [
    ...islandCircles,
    ...[...state.icebergs.values()]
      .filter((iceberg) => iceberg !== excludeIceberg)
      .map(({ x, z, radius }) => ({ x, z, radius })),
  ]
}

export function createOceanPlayer(
  name: string,
  randomSpawn: boolean,
  state: InstanceType<typeof OceanState>,
  gameConfig: GameConfig,
  worldHalfSize: number,
  islandCircles: readonly CircleObstacle[],
  shipClass: ShipClass = 'sailShip',
): InstanceType<typeof Player> | undefined {
  const player = new Player()
  player.name = name
  player.shipClass = shipClass
  player.fleetId = ''
  player.minionLevel = 0
  player.x = randomSpawn ? 0 : (Math.random() - 0.5) * 12
  player.z = randomSpawn ? 0 : (Math.random() - 0.5) * 12
  player.angle = 0
  player.gold = 0
  player.diamonds = 0
  const shipConfig = getShipConfig(gameConfig, shipClass)
  const stage = getShipStage(player.gold, shipConfig.stages)
  player.stage = stage.index
  player.scale = stage.scale
  player.maxHealth = stage.maxHealth
  player.health = stage.maxHealth
  player.burning = false
  player.frozen = false
  player.weaponId = shipClass === 'motorBoat' ? MACHINE_GUN.id : CANNON.id

  const circles = worldCircles(state, islandCircles)
  const position = randomSpawn
    ? findBotSpawn(
      player,
      state.players.values(),
      state.chests.values(),
      worldHalfSize,
      Math.random,
      circles,
      gameConfig.map.cornerRadiusPercent,
    )
    : findFreePosition(
      player,
      state.players.values(),
      state.chests.values(),
      worldHalfSize,
      circles,
      gameConfig.map.cornerRadiusPercent,
    )
  if (!position) return undefined
  player.x = position.x
  player.z = position.z
  return player
}

export { isShipPositionFree, shipCollisionRadius }
