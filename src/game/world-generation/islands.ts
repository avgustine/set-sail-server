import type { MapConfig } from '../../game-config.ts'
import { segmentCircleIntersectionTime, type CircleObstacle, type Point } from '../ship/collision/geometry.ts'
import { pointTouchesPolygon } from '../ship/collision/polygon.ts'
import { createIslandShape } from './island-shape.ts'
import { islandBounds, islandsTooClose } from './island-placement.ts'

export interface Island extends CircleObstacle {
  points: Point[]
}

export interface GeneratedIslands {
  seed: number
  islands: Island[]
}

const SLOT_ATTEMPTS = 1000
const LAYOUT_ATTEMPTS = 12
const MIN_WATER_GAP = 1
const MIN_AREA_WEIGHT = 0.6
const AREA_WEIGHT_RANGE = 0.8

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000
  }
}

export function generateIslands(
  config: Pick<MapConfig, 'size' | 'islandsCount' | 'landCoverage' | 'seed'>,
  randomSeed: () => number = Math.random,
): GeneratedIslands {
  const seed = config.seed ?? Math.floor(randomSeed() * 0x1_0000_0000) >>> 0
  const random = createSeededRandom(seed)
  const islands: Island[] = []
  if (config.islandsCount === 0 || config.landCoverage === 0) return { seed, islands }

  const weights = Array.from(
    { length: config.islandsCount },
    () => MIN_AREA_WEIGHT + random() * AREA_WEIGHT_RANGE,
  )
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0)
  const totalArea = config.size * config.size * config.landCoverage
  const worldHalfSize = config.size / 2
  const columns = Math.ceil(Math.sqrt(config.islandsCount))
  const rows = Math.ceil(config.islandsCount / columns)
  const cellWidth = config.size / columns
  const cellHeight = config.size / rows

  for (let layout = 0; layout < LAYOUT_ATTEMPTS; layout++) {
    islands.length = 0
    const pending = weights.map((weight, index) => {
      const shape = createIslandShape(totalArea * weight / weightTotal, random)
      return { id: index, ...shape, bounds: islandBounds(shape.points) }
    }).sort((a, b) => b.radius - a.radius)
    for (const [slot, island] of pending.entries()) {
      const row = Math.floor(slot / columns)
      const occupiedColumns = Math.min(columns, config.islandsCount - row * columns)
      const columnOffset = (columns - occupiedColumns) / 2
      const column = slot % columns
      const minX = -worldHalfSize - island.bounds.minX
      const maxX = worldHalfSize - island.bounds.maxX
      const minZ = -worldHalfSize - island.bounds.minZ
      const maxZ = worldHalfSize - island.bounds.maxZ
      if (minX > maxX || minZ > maxZ) break
      let placed: Island | undefined
      for (let attempt = 0; attempt < SLOT_ATTEMPTS; attempt++) {
        const gridX = -worldHalfSize + (columnOffset + column + 0.5 + (random() - 0.5) * 0.8) * cellWidth
        const gridZ = -worldHalfSize + (row + 0.5 + (random() - 0.5) * 0.8) * cellHeight
        const cornerFraction = random() * 0.12
        const candidate: Island = {
          x: config.islandsCount === 2 && attempt < 100
            ? (slot === 0 ? minX + (maxX - minX) * cornerFraction : maxX - (maxX - minX) * cornerFraction)
            : attempt < 40 ? Math.max(minX, Math.min(maxX, gridX)) : minX + random() * (maxX - minX),
          z: config.islandsCount === 2 && attempt < 100
            ? (slot === 0 ? minZ + (maxZ - minZ) * random() * 0.12 : maxZ - (maxZ - minZ) * random() * 0.12)
            : attempt < 40 ? Math.max(minZ, Math.min(maxZ, gridZ)) : minZ + random() * (maxZ - minZ),
          radius: island.radius,
          points: island.points,
        }
        if (islands.every((other) => !islandsTooClose(candidate, other, MIN_WATER_GAP))) {
          placed = candidate
          break
        }
      }
      if (!placed) break
      islands[island.id] = placed
    }
    if (islands.filter(Boolean).length === config.islandsCount) return { seed, islands }
  }
  throw new RangeError(
    `Unable to place ${config.islandsCount} islands at ${config.landCoverage * 100}% land coverage; ` +
    'reduce map.islandsCount or map.landCoverage, or increase map.size',
  )
}

export function isPointOnWater(
  x: number, z: number, circles: readonly CircleObstacle[], clearance = 0,
): boolean {
  return circles.every((circle) =>
    circle.points ? !pointTouchesPolygon({ x, z }, circle, clearance)
      : Math.hypot(x - circle.x, z - circle.z) >= circle.radius + clearance,
  )
}

export function isPathOnWater(
  start: Point, end: Point, circles: readonly CircleObstacle[],
  clearance = 0,
): boolean {
  return circles.every((circle) =>
    segmentCircleIntersectionTime(start, end, circle, clearance) === undefined,
  )
}
