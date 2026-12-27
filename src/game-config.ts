import { readFileSync } from 'node:fs'

export interface GameConfig {
  mapSize: number
  goldCount: number
  weather: Record<string, { chance: number }>
  chests: {
    count: number
    respawnSeconds: number
    rewardMin: number
    rewardMax: number
  }
  bots: {
    enabled: boolean
    count: number
  }
}

function record(value: unknown, name: string, keys?: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`)
  }
  const result = value as Record<string, unknown>
  for (const key of Object.keys(result)) {
    if (keys && !keys.includes(key)) throw new Error(`Unknown setting: ${name}.${key}`)
  }
  return result
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

export function parseGameConfig(value: unknown): GameConfig {
  const config = record(value, 'game', ['mapSize', 'goldCount', 'weather', 'chests', 'bots'])
  const chests = record(config.chests, 'chests', ['count', 'respawnSeconds', 'rewardMin', 'rewardMax'])
  const bots = record(config.bots, 'bots', ['enabled', 'count'])
  const weatherSettings = record(config.weather, 'weather')
  const weather: GameConfig['weather'] = Object.fromEntries(Object.entries(weatherSettings).map(([name, value]) => {
    if (!name.trim()) throw new TypeError('weather names must not be empty')
    const setting = record(value, `weather.${name}`, ['chance'])
    if (typeof setting.chance !== 'number' || !Number.isFinite(setting.chance) ||
        setting.chance < 0 || setting.chance > 1) {
      throw new RangeError(`weather.${name}.chance must be between 0 and 1`)
    }
    return [name, { chance: setting.chance }] as const
  }))
  if (!Object.values(weather).some((setting) => setting.chance > 0)) {
    throw new RangeError('weather must contain at least one positive chance')
  }
  if (typeof bots.enabled !== 'boolean') throw new TypeError('bots.enabled must be a boolean')
  if (typeof chests.respawnSeconds !== 'number' || !Number.isFinite(chests.respawnSeconds) ||
      chests.respawnSeconds < 0 || chests.respawnSeconds > 86400) {
    throw new RangeError('chests.respawnSeconds must be between 0 and 86400')
  }
  const rewardMin = integer(chests.rewardMin, 'chests.rewardMin', 0, 10000)
  const rewardMax = integer(chests.rewardMax, 'chests.rewardMax', 0, 10000)
  if (rewardMin > rewardMax) throw new RangeError('chests.rewardMin must not exceed chests.rewardMax')
  return {
    mapSize: integer(config.mapSize, 'mapSize', 20, 10000),
    goldCount: integer(config.goldCount, 'goldCount', 0, 10000),
    weather,
    chests: {
      count: integer(chests.count, 'chests.count', 0, 10000),
      respawnSeconds: chests.respawnSeconds,
      rewardMin,
      rewardMax,
    },
    bots: {
      enabled: bots.enabled,
      count: integer(bots.count, 'bots.count', 0, 10000),
    },
  }
}

export function loadGameConfig(path: URL = new URL('../game.config.json', import.meta.url)): GameConfig {
  const contents = readFileSync(path, 'utf8')
  let value: unknown
  try {
    value = JSON.parse(contents)
  } catch (error) {
    throw new Error(`Invalid JSON in ${path.href}`, { cause: error })
  }
  return parseGameConfig(value)
}
