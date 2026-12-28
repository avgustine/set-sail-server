import type { GameConfig, WindConfig, WindDirection } from '../../game-config.ts'
import { Hurricane } from '../../rooms/ocean/state.ts'

export const WEATHER_ZONE_SIZE = 40
export const WEATHER_CHANGE_MS = 90_000
export const WEATHER_TRANSITION_MS = 10_000

export interface HurricaneSnapshot {
  x: number
  z: number
  eyeRadius: number
  wallRadius: number
  outerRadius: number
  phase: number
  angularVelocity: number
  category: number
}

export interface WeatherSnapshot {
  zoneSize: number
  previousSeed: number
  seed: number
  progress: number
  windDirection?: string
  windSpeedMS?: number
  weights: ReadonlyMap<string, number>
  hurricanes?: ReadonlyMap<string, HurricaneSnapshot>
}

interface MutableWeather extends Omit<WeatherSnapshot, 'weights' | 'hurricanes' | 'windDirection' | 'windSpeedMS'> {
  windDirection: string
  windSpeedMS: number
  weights: Map<string, number>
  hurricanes: Map<string, HurricaneSnapshot>
}

export interface WeatherZoneChange {
  x: number
  z: number
  from: string | null
  to: string
}

function smoothstep(value: number): number {
  const clamped = Math.max(0, Math.min(1, value))
  return clamped * clamped * (3 - 2 * clamped)
}

export function hurricaneInfluence(weather: WeatherSnapshot, x: number, z: number) {
  let noEyes = 1
  let noWalls = 1
  let noCategoryWalls = 1
  for (const hurricane of weather.hurricanes?.values() ?? []) {
    const distance = Math.hypot(x - hurricane.x, z - hurricane.z)
    const eye = 1 - smoothstep((distance - hurricane.eyeRadius * 0.7) / (hurricane.eyeRadius * 0.3))
    const wall = 1 - smoothstep((distance - hurricane.wallRadius) / (hurricane.outerRadius - hurricane.wallRadius))
    noEyes *= 1 - eye
    noWalls *= 1 - wall
    noCategoryWalls *= 1 - wall * hurricane.category / 5
  }
  return { sunny: 1 - noEyes, storm: noEyes * (1 - noWalls), background: noEyes * noWalls,
    frequency: noEyes * (1 - noCategoryWalls) }
}

function zoneRandom(seed: number, x: number, z: number): number {
  let value = (seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(z, 0x85ebca77)) >>> 0
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d)
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b)
  return ((value ^ (value >>> 16)) >>> 0) / 0x100000000
}

function selectWeather(weights: readonly [string, number][], total: number, value: number): string {
  let remaining = value * total
  for (const [name, weight] of weights) {
    if (remaining < weight) return name
    remaining -= weight
  }
  throw new Error('Unable to select weather from configured weights')
}

const WIND_DIRECTIONS: readonly WindDirection[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']
const DEFAULT_WIND_CONFIG: WindConfig = { chance: 0, strategy: 'random', strengthUpToMS: 12 }

function getWeights(weather: WeatherSnapshot): { weights: [string, number][], total: number } {
  const weights = [...weather.weights].filter(([, weight]) => weight > 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0)
  if (total <= 0) throw new Error('Weather weights must contain a positive value')
  return { weights, total }
}

export function sampleWeatherAt(weather: WeatherSnapshot, x: number, z: number): Map<string, number> {
  const { weights, total } = getWeights(weather)
  const gridX = x / weather.zoneSize
  const gridZ = z / weather.zoneSize
  const left = Math.floor(gridX)
  const top = Math.floor(gridZ)
  const blendX = smoothstep(gridX - left)
  const blendZ = smoothstep(gridZ - top)
  const transition = smoothstep(weather.progress)
  const result = new Map<string, number>()

  for (const [zoneX, zoneZ, spatialWeight] of [
    [left, top, (1 - blendX) * (1 - blendZ)],
    [left + 1, top, blendX * (1 - blendZ)],
    [left, top + 1, (1 - blendX) * blendZ],
    [left + 1, top + 1, blendX * blendZ],
  ] as const) {
    for (const [seed, timeWeight] of [
      [weather.previousSeed, 1 - transition],
      [weather.seed, transition],
    ] as const) {
      const contribution = spatialWeight * timeWeight
      if (contribution === 0) continue
      const name = selectWeather(weights, total, zoneRandom(seed, zoneX, zoneZ))
      result.set(name, (result.get(name) ?? 0) + contribution)
    }
  }
  if (weather.hurricanes?.size) {
    const { sunny, storm, background } = hurricaneInfluence(weather, x, z)
    for (const [name, weight] of result) {
      if (background === 0) result.delete(name)
      else result.set(name, weight * background)
    }
    if (sunny > 0) result.set('sunny', (result.get('sunny') ?? 0) + sunny)
    if (storm > 0) result.set('thunderstorm', (result.get('thunderstorm') ?? 0) + storm)
  }
  return result
}

export function* weatherZoneChanges(
  weather: WeatherSnapshot, worldHalfSize: number, initial: boolean,
): Generator<WeatherZoneChange> {
  const { weights, total } = getWeights(weather)
  const min = Math.floor(-worldHalfSize / weather.zoneSize)
  const max = Math.ceil(worldHalfSize / weather.zoneSize)
  for (let x = min; x <= max; x++) {
    for (let z = min; z <= max; z++) {
      const to = selectWeather(weights, total, zoneRandom(weather.seed, x, z))
      const from = initial ? null : selectWeather(weights, total, zoneRandom(weather.previousSeed, x, z))
      if (initial || from !== to) {
        yield { x: x * weather.zoneSize, z: z * weather.zoneSize, from, to }
      }
    }
  }
}

export function createWeatherSystem(
  state: MutableWeather,
  config: Record<string, { chance: number }>,
  now: number,
  random: () => number = Math.random,
  onChange?: (initial: boolean) => void,
  options?: { hurricane: GameConfig['events']['hurricane'], worldHalfSize: number },
  windConfig: WindConfig = DEFAULT_WIND_CONFIG,
) {
  state.zoneSize = WEATHER_ZONE_SIZE
  state.hurricanes.clear()
  state.weights.clear()
  for (const [name, setting] of Object.entries(config)) {
    if (name !== 'wind') state.weights.set(name, setting.chance)
  }
  if (![...state.weights.values()].some((weight) => weight > 0)) {
    throw new Error('Weather weights must contain a positive value')
  }
  const nextSeed = () => Math.floor(random() * 0x100000000)
  state.seed = nextSeed()
  state.previousSeed = state.seed
  state.progress = 1
  let nextChange = now + WEATHER_CHANGE_MS
  let transitionStarted = now - WEATHER_TRANSITION_MS
  let nextId = 0
  let debugId: string | undefined
  const starts = new Map<string, number>()
  const naturalIds = new Set<string>()

  function addHurricane(x: number, z: number, category: number, time: number): string {
    const id = String(nextId++)
    const hurricane = new Hurricane()
    Object.assign(hurricane, {
      x, z, eyeRadius: 20, wallRadius: 40, outerRadius: 65,
      phase: 0, angularVelocity: 0.16 * category, category,
    })
    state.hurricanes.set(id, hurricane)
    starts.set(id, time)
    return id
  }

  function generateHurricanes(time: number): void {
    state.hurricanes.clear()
    starts.clear()
    naturalIds.clear()
    debugId = undefined
    if (!options) return
    const { count, rarity, categoryUpTo } = options.hurricane
    for (let slot = 0; slot < count; slot++) {
      if (random() >= rarity) continue
      const x = (random() * 2 - 1) * options.worldHalfSize
      const z = (random() * 2 - 1) * options.worldHalfSize
      const category = 1 + Math.floor(random() * categoryUpTo)
      naturalIds.add(addHurricane(x, z, category, time))
    }
  }
  function updateWind(): void {
    if (windConfig.chance === 0 || random() >= windConfig.chance) {
      state.windDirection = 'calm'
      state.windSpeedMS = 0
      return
    }
    const directions = windConfig.strategy === 'random' ? WIND_DIRECTIONS : windConfig.strategy
    const directionIndex = Math.min(directions.length - 1, Math.floor(random() * directions.length))
    const direction = directions[directionIndex]
    if (!direction) throw new Error('Wind direction list must not be empty')
    state.windDirection = direction
    state.windSpeedMS = windConfig.strengthUpToMS === 1
      ? 1
      : 1 + random() * (windConfig.strengthUpToMS - 1)
  }
  function setDebugWind(mode: 'calm' | 'max'): void {
    if (mode === 'calm') {
      state.windDirection = 'calm'
      state.windSpeedMS = 0
      return
    }
    const directions = windConfig.strategy === 'random' ? WIND_DIRECTIONS : windConfig.strategy
    const directionIndex = Math.min(directions.length - 1, Math.floor(random() * directions.length))
    const direction = directions[directionIndex]
    if (!direction) throw new Error('Wind direction list must not be empty')
    state.windDirection = direction
    state.windSpeedMS = windConfig.strengthUpToMS
  }
  generateHurricanes(now)
  updateWind()
  onChange?.(true)

  function update(time: number): void {
    while (time >= nextChange) {
      state.previousSeed = state.seed
      state.seed = nextSeed()
      transitionStarted = nextChange
      generateHurricanes(nextChange)
      updateWind()
      nextChange += WEATHER_CHANGE_MS
      onChange?.(false)
    }
    state.progress = Math.max(0, Math.min(1, (time - transitionStarted) / WEATHER_TRANSITION_MS))
    for (const [id, hurricane] of state.hurricanes) {
      const start = starts.get(id)
      if (start !== undefined) hurricane.phase = ((time - start) / 1000 * hurricane.angularVelocity) % (2 * Math.PI)
    }
  }

  return {
    update,
    setDebugWind,
    sampleAt: (x: number, z: number) => sampleWeatherAt(state, x, z),
    spawnHurricane: (x: number, z: number, time: number) => {
      if (debugId !== undefined) {
        state.hurricanes.delete(debugId)
        starts.delete(debugId)
      } else if (state.hurricanes.size >= Math.max(1, options?.hurricane.count ?? 0)) {
        const id = naturalIds.values().next().value
        if (id !== undefined) {
          state.hurricanes.delete(id)
          starts.delete(id)
          naturalIds.delete(id)
        }
      }
      const category = 1 + Math.floor(random() * (options?.hurricane.categoryUpTo ?? 1))
      debugId = addHurricane(x, z, category, time)
    },
  }
}
