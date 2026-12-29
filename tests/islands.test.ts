import assert from 'node:assert/strict'
import test from 'node:test'
import { isShipPositionFree } from '../src/game/ship/collision/geometry.ts'
import { moveShips } from '../src/game/ship/collision/motion.ts'
import type { MotionCommand } from '../src/game/ship/movement.ts'
import { createChestSystem } from '../src/game/world-rewards/chests.ts'
import { findGoldSpawn } from '../src/game/world-rewards/gold.ts'
import { createCombat, hasTargetAhead, type CombatPlayer, type Projectile } from '../src/game/weapons/combat.ts'
import { generateIslands, isPathOnWater, isPointOnWater } from '../src/game/world-generation/islands.ts'
import { createIslandShape, polygonArea } from '../src/game/world-generation/island-shape.ts'
import { islandBounds, islandsTooClose } from '../src/game/world-generation/island-placement.ts'
import { loadGameConfig } from '../src/game-config.ts'

const mapConfig = { size: 400, islandsCount: 2, landCoverage: 0.3, seed: 42 }
const bayIsland = { x: 0, z: 0, radius: Math.hypot(10, 10), points: [
  { x: -10, z: -10 }, { x: 10, z: -10 }, { x: 10, z: -5 }, { x: 0, z: -5 },
  { x: 0, z: 5 }, { x: 10, z: 5 }, { x: 10, z: 10 }, { x: -10, z: 10 },
] }

test('seeded map generation is deterministic, bounded, separated, and near target coverage', () => {
  // Arrange
  const config = mapConfig

  // Act
  const first = generateIslands(config)
  const second = generateIslands(config)
  const coverage = first.islands.reduce((sum, island) => sum + polygonArea(island.points), 0) /
    mapConfig.size ** 2

  // Assert
  assert.deepEqual(second, first)
  assert.equal(first.islands.length, mapConfig.islandsCount)
  assert.ok(first.islands.every((island) => island.points.every((point) =>
    Math.abs(island.x + point.x) <= mapConfig.size / 2 &&
    Math.abs(island.z + point.z) <= mapConfig.size / 2)))
  for (let index = 0; index < first.islands.length; index++) {
    const island = first.islands[index]!
    for (const other of first.islands.slice(index + 1)) {
      assert.equal(islandsTooClose(island, other, 1), false)
    }
  }
  assert.ok(Math.abs(coverage - mapConfig.landCoverage) < 1e-10)
  assert.notEqual(first.islands[0]?.radius, first.islands[1]?.radius)
  assert.ok(first.islands.every((island) => island.points.length === 40 &&
    island.points.every((point) => Math.hypot(point.x, point.z) <= island.radius + 1e-8)))
  assert.ok(first.islands.some((island) =>
    island.points.some((point) => Math.hypot(point.x, point.z) < island.radius * 0.9)))
})

test('gold and chest spawns avoid island land', async () => {
  // Arrange
  const island = { x: 0, z: 0, radius: 5 }
  const values = [0.5, 0.5, 0.75, 0.75]
  const chestValues = [0.5, 0.5, 0.9, 0.9]
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const chestSystem = createChestSystem(
    chests, () => [], 1, 0, 50, () => ({ x: 0, z: 0, hits: 0 }), () => {},
    () => chestValues.shift() ?? 0.9, [island],
  )

  // Act
  const coinSpawn = findGoldSpawn([], 50, () => values.shift() ?? 0.75, [island])
  chestSystem.update(0)

  // Assert
  assert.ok(coinSpawn)
  assert.ok(Math.hypot(coinSpawn.x, coinSpawn.z) >= island.radius + 0.55)
  const chest = chests.get('0')
  assert.ok(chest)
  assert.ok(Math.hypot(chest.x, chest.z) >= island.radius + Math.hypot(0.9, 0.7))
})

test('unseeded map generation obtains a uint32 seed from the supplied random source', () => {
  // Arrange
  const config = { size: 100, islandsCount: 0, landCoverage: 0 }

  // Act
  const generated = generateIslands(config, () => 0.5)

  // Assert
  assert.equal(generated.seed, 0x8000_0000)
  assert.deepEqual(generated.islands, [])
})

test('water checks reject island interiors and paths crossing an island', () => {
  // Arrange
  const island = { x: 0, z: 0, radius: 5 }
  const circles = [island]

  // Act
  const centerIsWater = isPointOnWater(0, 0, circles)
  const outerPointIsWater = isPointOnWater(8, 0, circles, 1)
  const crossingPathIsWater = isPathOnWater({ x: -10, z: 0 }, { x: 10, z: 0 }, circles)
  const tangentPathIsWater = isPathOnWater({ x: -10, z: 6 }, { x: 10, z: 6 }, circles)

  // Assert
  assert.equal(centerIsWater, false)
  assert.equal(outerPointIsWater, true)
  assert.equal(crossingPathIsWater, false)
  assert.equal(tangentPathIsWater, true)
})

test('island land blocks cannon fire and bot target checks', () => {
  // Arrange
  const owner: CombatPlayer = { x: 0, z: 0, angle: 0, health: 100, gold: 0, scale: 1, weaponId: 'cannon' }
  const target: CombatPlayer = { ...owner, z: -20 }
  const players = new Map([['owner', owner], ['target', target]])
  const projectiles = new Map<string, Projectile>()
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const islands = [{ x: 0, z: -10, radius: 3 }]
  const combat = createCombat(
    players, projectiles, () => ({ ownerId: '', weaponId: '', x: 0, z: 0, angle: 0 }),
    () => {}, 120, chests, () => {}, loadGameConfig(undefined, null).ships.sailShip.stages, islands,
  )

  // Act
  const fireResult = combat.fire('owner', 0)
  const botCanSeeTarget = hasTargetAhead('owner', owner, players, chests.values(), islands)
  combat.update(1)

  // Assert
  assert.equal(fireResult, 'fired')
  assert.equal(botCanSeeTarget, false)
  assert.equal(target.health, 100)
  assert.equal(projectiles.size, 0)
})

test('default island parameters place successfully across a range of map seeds', () => {
  // Arrange
  const config = { size: 400, islandsCount: 2, landCoverage: 0.3 }

  // Act
  const generated = Array.from({ length: 100 }, (_, seed) => generateIslands({ ...config, seed }))

  // Assert
  assert.ok(generated.every(({ islands }) => islands.length === 2))
})

test('shape families include elongated islands, crescents and bays without changing area', () => {
  // Arrange
  const choices = [0.1, 0.3, 0.6, 0.9]
  const createRandom = (choice: number) => {
    let index = 0
    return () => index++ === 0 ? choice : 0.25
  }

  // Act
  const shapes = choices.map((choice) => createIslandShape(100, createRandom(choice)))
  const bounds = shapes.map(({ points }) => islandBounds(points))
  const concave = shapes.map(({ points }) => points.some((point, index) => {
    const next = points[(index + 1) % points.length]!
    const after = points[(index + 2) % points.length]!
    return (next.x - point.x) * (after.z - next.z) - (next.z - point.z) * (after.x - next.x) < -1e-8
  }))

  // Assert
  assert.ok(shapes.every(({ points }) => points.length === 40 && Math.abs(polygonArea(points) - 100) < 1e-8))
  assert.ok((bounds[1]!.maxZ - bounds[1]!.minZ) / (bounds[1]!.maxX - bounds[1]!.minX) > 2)
  assert.equal(concave[2], true)
  assert.equal(concave[3], true)
  assert.notDeepEqual(shapes[2]!.points, shapes[3]!.points)
})

test('placement detects crossing, containment and narrow gaps but permits a bay', () => {
  // Arrange
  const rectangle = (x: number, z: number, width: number, height: number) => ({ x, z, points: [
    { x: -width, z: -height }, { x: width, z: -height },
    { x: width, z: height }, { x: -width, z: height },
  ] })
  const horizontal = rectangle(0, 0, 5, 1)
  const vertical = rectangle(0, 0, 1, 5)
  const inner = rectangle(0, 0, 0.25, 0.25)
  const near = rectangle(0, 2.9, 5, 1)
  const separated = rectangle(0, 3.1, 5, 1)
  const inBay = rectangle(6, 0, 1, 1)

  // Act
  const crossing = islandsTooClose(horizontal, vertical, 1)
  const contained = islandsTooClose(horizontal, inner, 1)
  const narrowGap = islandsTooClose(horizontal, near, 1)
  const wideGap = islandsTooClose(horizontal, separated, 1)
  const bayBlocked = islandsTooClose(bayIsland, inBay, 1)

  // Assert
  assert.equal(crossing, true)
  assert.equal(contained, true)
  assert.equal(narrowGap, true)
  assert.equal(wideGap, false)
  assert.equal(bayBlocked, false)
})

test('thirty islands retain their configured area and water gaps for different seeds', () => {
  // Arrange
  const config = { size: 400, islandsCount: 30, landCoverage: 0.3 }

  // Act
  const maps = Array.from({ length: 100 }, (_, seed) => generateIslands({ ...config, seed }))
  const validMaps = maps.map(({ islands }) => {
    const area = islands.reduce((total, island) => total + polygonArea(island.points), 0)
    const bounded = islands.every((island) => island.points.every((point) =>
      Math.abs(island.x + point.x) <= config.size / 2 && Math.abs(island.z + point.z) <= config.size / 2))
    const separated = islands.every((island, index) =>
      islands.slice(index + 1).every((other) => !islandsTooClose(island, other, 1)))
    const simple = islands.every(({ points }) => points.every((point, index) => {
      const next = points[(index + 1) % points.length]!
      const cross = (first: typeof point, second: typeof point, third: typeof point) =>
        (second.x - first.x) * (third.z - first.z) - (second.z - first.z) * (third.x - first.x)
      return points.every((other, otherIndex) => {
        if (otherIndex === index || otherIndex === (index + 1) % points.length ||
            (otherIndex + 1) % points.length === index) return true
        const otherNext = points[(otherIndex + 1) % points.length]!
        return cross(point, next, other) * cross(point, next, otherNext) >= 0 ||
          cross(other, otherNext, point) * cross(other, otherNext, next) >= 0
      })
    }))
    return islands.length === config.islandsCount && bounded && separated && simple &&
      Math.abs(area / config.size ** 2 - config.landCoverage) < 1e-10
  })

  // Assert
  assert.ok(validMaps.every(Boolean))
})

test('ships cannot sail through island land and ship placement rejects island overlap', () => {
  // Arrange
  const island = { x: 0, z: 0, radius: 5 }
  const ship = { x: 0, z: 12, angle: 0, scale: 1 }
  const players = new Map([['ship', ship]])
  const input: MotionCommand = { movement: { forward: 1, turn: 0 }, speed: 100, turnSpeed: 0 }

  // Act
  moveShips(players, [], new Map([['ship', input]]), 1, 50, [island])
  const stoppedPositionIsFree = isShipPositionFree(ship, players.values(), [], 50, [island])

  // Assert
  assert.ok(stoppedPositionIsFree)
  assert.ok(Math.hypot(ship.x - island.x, ship.z - island.z) >= island.radius + Math.hypot(0.85, 2.1) + 0.5 - 1e-5)
  assert.ok(ship.z < 12)
  assert.ok(ship.z > island.radius)
})

test('a concave island keeps its bay navigable while blocking passage through land', () => {
  // Arrange
  const island = bayIsland
  const ship = { x: 20, z: 0, angle: Math.PI / 2, scale: 1 }
  const players = new Map([['ship', ship]])
  const command: MotionCommand = { movement: { forward: 1, turn: 0 }, speed: 40, turnSpeed: 0 }

  // Act
  const bayIsWater = isPointOnWater(5, 0, [island])
  const islandIsWater = isPointOnWater(-5, 0, [island])
  const pathIntoBayIsClear = isPathOnWater({ x: 20, z: 0 }, { x: 5, z: 0 }, [island])
  const pathAcrossLandIsClear = isPathOnWater({ x: 20, z: 0 }, { x: -20, z: 0 }, [island])
  moveShips(players, [], new Map([['ship', command]]), 1, 50, [island])

  // Assert
  assert.equal(bayIsWater, true)
  assert.equal(islandIsWater, false)
  assert.equal(pathIntoBayIsClear, true)
  assert.equal(pathAcrossLandIsClear, false)
  assert.ok(ship.x > 2.5 && ship.x < 2.7)
  assert.ok(isShipPositionFree(ship, players.values(), [], 50, [island]))
})

test('coins can spawn in a bay but not on the island', () => {
  // Arrange
  const values = [0.45, 0.5, 0.55, 0.5]

  // Act
  const position = findGoldSpawn([], 52, () => values.shift() ?? 0.55, [bayIsland])

  // Assert
  assert.deepEqual(position, { x: 5.000000000000004, z: 0 })
})

test('cannonballs pass through bay water but cannot cross the island', () => {
  // Arrange
  const owner: CombatPlayer = {
    x: 15, z: 0, angle: Math.PI / 2, health: 100, gold: 0, scale: 1, weaponId: 'cannon',
  }
  const target: CombatPlayer = { ...owner, x: 5 }
  const players = new Map([['owner', owner], ['target', target]])
  const projectiles = new Map<string, Projectile>()
  const chests = new Map<string, { x: number, z: number, hits: number }>()
  const combat = createCombat(
    players, projectiles, () => ({ ownerId: '', weaponId: '', x: 0, z: 0, angle: 0 }),
    () => {}, 120, chests, () => {}, loadGameConfig(undefined, null).ships.sailShip.stages, [bayIsland],
  )

  // Act
  const canHitInBay = hasTargetAhead('owner', owner, players, chests.values(), [bayIsland])
  combat.fire('owner', 0)
  combat.update(1)
  target.x = -5
  const canHitBehindLand = hasTargetAhead('owner', owner, players, chests.values(), [bayIsland])
  combat.fire('owner', 300)
  combat.update(1)

  // Assert
  assert.equal(canHitInBay, true)
  assert.equal(target.health, 75)
  assert.equal(canHitBehindLand, false)
  assert.equal(projectiles.size, 0)
})
