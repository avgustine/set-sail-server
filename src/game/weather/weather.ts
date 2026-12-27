import type { GameConfig } from '../../game-config.ts'

export const WEATHER_ZONE_SIZE = 40
export const WEATHER_CHANGE_MS = 90_000
export const WEATHER_TRANSITION_MS = 10_000

export interface WeatherSnapshot {
  zoneSize: number
  previousSeed: number
  seed: number
  progress: number
  weights: ReadonlyMap<string, number>
}

interface MutableWeather extends Omit<WeatherSnapshot, 'weights'> {
  weights: Map<string, number>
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
  config: GameConfig['weather'],
  now: number,
  random: () => number = Math.random,
  onChange?: (initial: boolean) => void,
) {
  state.zoneSize = WEATHER_ZONE_SIZE
  state.weights.clear()
  for (const [name, setting] of Object.entries(config)) state.weights.set(name, setting.chance)
  if (![...state.weights.values()].some((weight) => weight > 0)) {
    throw new Error('Weather weights must contain a positive value')
  }
  const nextSeed = () => Math.floor(random() * 0x100000000)
  state.seed = nextSeed()
  state.previousSeed = state.seed
  state.progress = 1
  let nextChange = now + WEATHER_CHANGE_MS
  let transitionStarted = now - WEATHER_TRANSITION_MS
  onChange?.(true)

  function update(time: number): void {
    while (time >= nextChange) {
      state.previousSeed = state.seed
      state.seed = nextSeed()
      transitionStarted = nextChange
      nextChange += WEATHER_CHANGE_MS
      onChange?.(false)
    }
    state.progress = Math.max(0, Math.min(1, (time - transitionStarted) / WEATHER_TRANSITION_MS))
  }

  return {
    update,
    sampleAt: (x: number, z: number) => sampleWeatherAt(state, x, z),
  }
}
