import { axes, shipBox, type CollisionShip } from '../ship/collision/geometry.ts'
import { hurricaneInfluence, sampleWeatherAt, type WeatherSnapshot } from './weather.ts'

interface LightningPlayer extends CollisionShip {
  health: number
}

interface Strike {
  x: number
  z: number
  targetId: string | null
}

const MIN_INTERVAL_MS = 2000
const INTERVAL_RANGE_MS = 5000

function integral(value: number, upper: boolean): number {
  const smoothIntegral = value ** 3 - value ** 4 / 2
  return upper ? smoothIntegral : value - smoothIntegral
}

function sampleAxis(min: number, max: number, upper: boolean, random: () => number): number {
  const start = integral(min, upper)
  const target = start + random() * (integral(max, upper) - start)
  let low = min
  let high = max
  for (let i = 0; i < 32; i++) {
    const mid = (low + high) / 2
    if (integral(mid, upper) < target) low = mid
    else high = mid
  }
  return (low + high) / 2
}

function strikePoint(
  weather: WeatherSnapshot, cellX: number, cellZ: number, halfSize: number, random: () => number,
): { x: number, z: number } | undefined {
  const size = weather.zoneSize
  const left = cellX * size
  const top = cellZ * size
  const minX = Math.max(0, (-halfSize - left) / size)
  const maxX = Math.min(1, (halfSize - left) / size)
  const minZ = Math.max(0, (-halfSize - top) / size)
  const maxZ = Math.min(1, (halfSize - top) / size)
  if (minX >= maxX || minZ >= maxZ) return undefined

  const intersectsHurricane = [...weather.hurricanes?.values() ?? []].some((hurricane) => {
    const x = Math.max(left + minX * size, Math.min(hurricane.x, left + maxX * size))
    const z = Math.max(top + minZ * size, Math.min(hurricane.z, top + maxZ * size))
    return Math.hypot(x - hurricane.x, z - hurricane.z) < hurricane.outerRadius
  })
  if (intersectsHurricane) {
    for (let attempt = 0; attempt < 128; attempt++) {
      const x = left + (minX + random() * (maxX - minX)) * size
      const z = top + (minZ + random() * (maxZ - minZ)) * size
      if (random() < (sampleWeatherAt(weather, x, z).get('thunderstorm') ?? 0)) return { x, z }
    }
    return undefined
  }

  // Sample the same smoothstep blend used by the weather system, weighted by storm intensity.
  const corners = ([0, 1] as const).flatMap((x) => ([0, 1] as const).map((z) => {
    const intensity = sampleWeatherAt(weather, left + x * size, top + z * size).get('thunderstorm') ?? 0
    const weight = intensity * (integral(maxX, x === 1) - integral(minX, x === 1)) *
      (integral(maxZ, z === 1) - integral(minZ, z === 1))
    return { x, z, weight }
  }))
  const total = corners.reduce((sum, corner) => sum + corner.weight, 0)
  if (total <= 0) return undefined
  let choice = random() * total
  const corner = corners.find((candidate) => {
    choice -= candidate.weight
    return choice < 0
  })
  if (!corner) throw new Error('Unable to select thunderstorm strike position')
  return {
    x: left + sampleAxis(minX, maxX, corner.x === 1, random) * size,
    z: top + sampleAxis(minZ, maxZ, corner.z === 1, random) * size,
  }
}

function containsPoint(ship: LightningPlayer, x: number, z: number): boolean {
  const box = shipBox(ship)
  const [width, length] = axes(box)
  const dx = x - box.x
  const dz = z - box.z
  return Math.abs(dx * width.x + dz * width.z) <= box.halfWidth &&
    Math.abs(dx * length.x + dz * length.z) <= box.halfLength
}

export function createLightningSystem(
  players: Iterable<[string, LightningPlayer]>,
  weather: WeatherSnapshot,
  worldHalfSize: number,
  onStrike: (strike: Strike, now: number) => void,
  random: () => number = Math.random,
) {
  const nextStrikes = new Map<string, number>()

  function nextInterval(cell: { x: number, z: number }): number {
    const size = weather.zoneSize
    const x = (Math.max(-worldHalfSize, cell.x * size) + Math.min(worldHalfSize, (cell.x + 1) * size)) / 2
    const z = (Math.max(-worldHalfSize, cell.z * size) + Math.min(worldHalfSize, (cell.z + 1) * size)) / 2
    const intensity = sampleWeatherAt(weather, x, z).get('thunderstorm') ?? 0
    return (MIN_INTERVAL_MS + INTERVAL_RANGE_MS * random() ** (0.5 + 1.5 * intensity)) /
      (1 + hurricaneInfluence(weather, x, z).frequency)
  }

  function update(now: number): void {
    const cells = new Map<string, { x: number, z: number }>()
    for (const [, player] of players) {
      if (player.health <= 0) continue
      const box = shipBox(player)
      const [width, length] = axes(box)
      const extentX = Math.abs(width.x) * box.halfWidth + Math.abs(length.x) * box.halfLength
      const extentZ = Math.abs(width.z) * box.halfWidth + Math.abs(length.z) * box.halfLength
      const size = weather.zoneSize
      const firstX = Math.max(Math.floor(-worldHalfSize / size), Math.floor((box.x - extentX) / size))
      const lastX = Math.min(Math.ceil(worldHalfSize / size) - 1, Math.floor((box.x + extentX) / size))
      const firstZ = Math.max(Math.floor(-worldHalfSize / size), Math.floor((box.z - extentZ) / size))
      const lastZ = Math.min(Math.ceil(worldHalfSize / size) - 1, Math.floor((box.z + extentZ) / size))
      for (let x = firstX; x <= lastX; x++) {
        for (let z = firstZ; z <= lastZ; z++) cells.set(`${x},${z}`, { x, z })
      }
    }
    for (const key of nextStrikes.keys()) if (!cells.has(key)) nextStrikes.delete(key)
    for (const [key, cell] of cells) {
      const due = nextStrikes.get(key)
      if (due === undefined) {
        nextStrikes.set(key, now + nextInterval(cell))
        continue
      }
      if (now < due) continue
      nextStrikes.set(key, now + nextInterval(cell))
      const point = strikePoint(weather, cell.x, cell.z, worldHalfSize, random)
      if (!point) continue
      let targetId: string | null = null
      for (const [id, player] of players) {
        if (player.health > 0 && containsPoint(player, point.x, point.z) &&
            (targetId === null || id < targetId)) targetId = id
      }
      onStrike({ ...point, targetId }, now)
    }
  }

  return { update }
}
