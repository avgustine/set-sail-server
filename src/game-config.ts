import { readFileSync } from 'node:fs'

export interface ShipStageConfig {
  goldRequired: number
  speed: number
  acceleration: number
  deceleration: number
  turnSpeed: number
  cannons?: number
  machineGuns?: number
  missileLauncher?: number
}

export type ShipClass = 'sailShip' | 'motorBoat'

export interface ShipClassConfig {
  stages: ShipStageConfig[]
  windResponse: number
  basicMinionPriceGold: number
  minionUpgradePriceDiamonds: number
}

export type WindDirection = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'

export interface WindConfig {
  chance: number
  strategy: 'random' | WindDirection[]
  strengthUpToMS: number
}

export type WeatherConfig = Record<string, { chance: number }> & { wind: WindConfig }

export interface MapConfig {
  generation: 'random'
  name?: string
  size: number
  islandsCount: number
  landCoverage: number
  cornerRadiusPercent: number
  seed?: number
}

export interface WorldRewardsConfig {
  goldCount: number
  diamondCount: number
  diamondRespawnSeconds: number
  rumBottlesCounts: number
  rumBottleRestoreHP: number
  rumBottleRespawnAfterSeconds: number
  chests: {
    count: number
    respawnSeconds: number
    rewardMin: number
    rewardMax: number
  }
}

export interface GameConfig {
  map: MapConfig
  goldCount: number
  worldRewards: WorldRewardsConfig
  ships: Record<ShipClass, ShipClassConfig>
  weather: WeatherConfig
  events: {
    hurricane: { count: number, rarity: number, categoryUpTo: number }
    iceberg: {
      count: number
      rarity: number
      ttlSeconds: number
      boundSpawn?: 's' | 'w' | 'n' | 'e'
    }
  }
  bots: {
    enabled: boolean
    count: number
    respawnSeconds: number
    fireRatePerSecond: number
    botNames: string[]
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

function positiveNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`)
  }
  return value
}

function nonNegativeNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`)
  }
  return value
}

const windDirections: readonly WindDirection[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']

function isWindDirection(value: unknown): value is WindDirection {
  return typeof value === 'string' && windDirections.some((direction) => direction === value)
}

function parseWindConfig(value: unknown): WindConfig {
  const setting = record(value, 'weather.wind', ['chance', 'strategy', 'strengthUpToMS'])
  if (typeof setting.chance !== 'number' || !Number.isFinite(setting.chance) ||
      setting.chance < 0 || setting.chance > 1) {
    throw new RangeError('weather.wind.chance must be between 0 and 1')
  }
  if (typeof setting.strengthUpToMS !== 'number' || !Number.isFinite(setting.strengthUpToMS) ||
      setting.strengthUpToMS < 1) {
    throw new RangeError('weather.wind.strengthUpToMS must be at least 1')
  }
  let strategy: WindConfig['strategy']
  if (setting.strategy === 'random') {
    strategy = 'random'
  } else if (Array.isArray(setting.strategy) && setting.strategy.length > 0) {
    const directions: WindDirection[] = []
    for (const direction of setting.strategy) {
      if (!isWindDirection(direction)) {
        throw new TypeError('weather.wind.strategy must contain valid compass directions')
      }
      directions.push(direction)
    }
    strategy = directions
  } else {
    throw new TypeError('weather.wind.strategy must be "random" or a non-empty array of compass directions')
  }
  return { chance: setting.chance, strategy, strengthUpToMS: setting.strengthUpToMS }
}

export function isShipClass(value: unknown): value is ShipClass {
  return value === 'sailShip' || value === 'motorBoat'
}

export function getShipConfig(config: GameConfig, shipClass: string): ShipClassConfig {
  if (!isShipClass(shipClass)) throw new Error(`Unknown ship class: ${shipClass}`)
  return config.ships[shipClass]
}

function parseShipConfig(value: unknown, shipClass: ShipClass): ShipClassConfig {
  const name = `ships.${shipClass}`
  const ship = record(value, name, [
    'stages', 'windResponse', 'basicMinionPriceGold', 'minionUpgradePriceDiamonds',
  ])
  const windResponse = nonNegativeNumber(ship.windResponse, `${name}.windResponse`)
  const basicMinionPriceGold = integer(
    ship.basicMinionPriceGold, `${name}.basicMinionPriceGold`, 0, Number.MAX_SAFE_INTEGER,
  )
  const minionUpgradePriceDiamonds = ship.minionUpgradePriceDiamonds === undefined
    ? 5
    : integer(
      ship.minionUpgradePriceDiamonds, `${name}.minionUpgradePriceDiamonds`, 0, Number.MAX_SAFE_INTEGER,
    )
  if (!Array.isArray(ship.stages) || ship.stages.length !== 3) {
    throw new RangeError(`${name}.stages must contain exactly 3 stages`)
  }
  const weaponField = shipClass === 'sailShip' ? 'cannons' : 'machineGuns'
  const stages = ship.stages.map((value: unknown, index: number): ShipStageConfig => {
    const stageName = `${name}.stages[${index}]`
    const stage = record(value, stageName, [
      'goldRequired', 'speed', 'acceleration', 'deceleration', 'turnSpeed',
      'cannons', 'machineGuns', 'missileLauncher',
    ])
    if (shipClass === 'sailShip' && ('machineGuns' in stage || 'missileLauncher' in stage)) {
      throw new TypeError(`${stageName} may only configure cannons`)
    }
    if (shipClass === 'motorBoat' && 'cannons' in stage) {
      throw new TypeError(`${stageName} may only configure machineGuns`)
    }
    const goldRequired = integer(stage.goldRequired, `${stageName}.goldRequired`, 0, Number.MAX_SAFE_INTEGER)
    if (typeof stage.speed !== 'number' || !Number.isFinite(stage.speed) || stage.speed < 0) {
      throw new RangeError(`${stageName}.speed must be a non-negative finite number`)
    }
    const weaponCount = integer(stage[weaponField], `${stageName}.${weaponField}`, 1, 100)
    const common = {
      goldRequired, speed: stage.speed,
      acceleration: positiveNumber(stage.acceleration, `${stageName}.acceleration`),
      deceleration: positiveNumber(stage.deceleration, `${stageName}.deceleration`),
      turnSpeed: positiveNumber(stage.turnSpeed, `${stageName}.turnSpeed`),
    }
    if (shipClass === 'sailShip') return { ...common, cannons: weaponCount }
    return {
      ...common,
      machineGuns: weaponCount,
      ...(stage.missileLauncher === undefined
        ? {}
        : { missileLauncher: integer(stage.missileLauncher, `${stageName}.missileLauncher`, 1, 100) }),
    }
  })
  if (stages[0]?.goldRequired !== 0 ||
      stages.some((stage, index) => index > 0 && stage.goldRequired <= stages[index - 1]!.goldRequired)) {
    throw new RangeError(`${name}.stages goldRequired must start at 0 and increase strictly`)
  }
  if (shipClass === 'motorBoat' &&
      (stages.slice(0, -1).some((stage) => stage.missileLauncher !== undefined) ||
        stages.at(-1)?.missileLauncher === undefined)) {
    throw new RangeError('ships.motorBoat must unlock missileLauncher only at the final stage')
  }
  return { stages, windResponse, basicMinionPriceGold, minionUpgradePriceDiamonds }
}

export function parseGameConfig(value: unknown): GameConfig {
  const config = record(value, 'game', ['map', 'goldCount', 'worldRewards', 'ships', 'weather', 'events', 'chests', 'bots'])
  const map = record(config.map, 'map', ['generation', 'name', 'size', 'islandsCount', 'landCoverage', 'cornerRadiusPercent', 'seed'])
  if (map.generation !== 'random') {
    throw new TypeError('map.generation must be "random"; preset generation is not implemented yet')
  }
  if (map.name !== undefined &&
    (typeof map.name !== 'string' || map.name.trim().length === 0 || map.name.trim().length > 64)) {
    throw new TypeError('map.name must contain 1 to 64 characters when specified')
  }
  const mapConfig: MapConfig = {
    generation: 'random',
    ...(map.name === undefined ? {} : { name: (map.name as string).trim() }),
    size: integer(map.size, 'map.size', 20, 10000),
    islandsCount: integer(map.islandsCount, 'map.islandsCount', 0, 100),
    landCoverage: nonNegativeNumber(map.landCoverage, 'map.landCoverage'),
    cornerRadiusPercent: map.cornerRadiusPercent === undefined
      ? 20
      : integer(map.cornerRadiusPercent, 'map.cornerRadiusPercent', 0, 50),
    ...(map.seed === undefined ? {} : { seed: integer(map.seed, 'map.seed', 0, 0xffff_ffff) }),
  }
  if (mapConfig.landCoverage > 0.5) {
    throw new RangeError('map.landCoverage must not exceed 0.5')
  }
  if ((mapConfig.islandsCount === 0) !== (mapConfig.landCoverage === 0)) {
    throw new RangeError('map.islandsCount and map.landCoverage must both be zero or both be positive')
  }
  const events = record(config.events, 'events', ['hurricane', 'iceberg'])
  const hurricane = record(events.hurricane, 'events.hurricane', ['count', 'rarity', 'categoryUpTo'])
  const iceberg = record(events.iceberg, 'events.iceberg', ['count', 'rarity', 'ttlSeconds', 'boundSpawn'])
  const boundSpawn = iceberg.boundSpawn
  if (boundSpawn !== undefined &&
      boundSpawn !== 's' && boundSpawn !== 'w' && boundSpawn !== 'n' && boundSpawn !== 'e') {
    throw new TypeError('events.iceberg.boundSpawn must be "s", "w", "n" or "e"')
  }
  if (typeof hurricane.rarity !== 'number' || !Number.isFinite(hurricane.rarity) ||
      hurricane.rarity < 0 || hurricane.rarity > 1) {
    throw new RangeError('events.hurricane.rarity must be between 0 and 1')
  }
  if (typeof iceberg.rarity !== 'number' || !Number.isFinite(iceberg.rarity) ||
      iceberg.rarity < 0 || iceberg.rarity > 1) {
    throw new RangeError('events.iceberg.rarity must be between 0 and 1')
  }
  if (typeof iceberg.ttlSeconds !== 'number' || !Number.isFinite(iceberg.ttlSeconds) ||
      iceberg.ttlSeconds <= 0 || iceberg.ttlSeconds > 86400) {
    throw new RangeError('events.iceberg.ttlSeconds must be between 0 and 86400')
  }
  let worldRewards: Record<string, unknown>
  if (config.worldRewards === undefined) {
    worldRewards = {
      goldCount: integer(config.goldCount, 'goldCount', 0, 10000),
      diamondCount: 0,
      diamondRespawnSeconds: 10,
      rumBottlesCounts: 10,
      rumBottleRestoreHP: 25,
      rumBottleRespawnAfterSeconds: 10,
    }
  } else {
    worldRewards = record(config.worldRewards, 'worldRewards', [
      'goldCount', 'diamondCount', 'diamondRespawnSeconds',
      'rumBottlesCounts', 'rumBottleRestoreHP', 'rumBottleRespawnAfterSeconds', 'chests',
    ])
  }
  const chests = record(worldRewards.chests ?? config.chests, 'worldRewards.chests', [
    'count', 'respawnSeconds', 'rewardMin', 'rewardMax',
  ])
  const bots = record(config.bots, 'bots', ['enabled', 'count', 'respawnSeconds', 'fireRatePerSecond', 'botNames'])
  const ships = record(config.ships, 'ships', ['sailShip', 'motorBoat'])
  const shipConfigs: GameConfig['ships'] = {
    sailShip: parseShipConfig(ships.sailShip, 'sailShip'),
    motorBoat: parseShipConfig(ships.motorBoat, 'motorBoat'),
  }
  const weatherSettings = record(config.weather, 'weather')
  const wind = parseWindConfig(weatherSettings.wind)
  const weatherProfiles = Object.fromEntries(
    Object.entries(weatherSettings)
      .filter(([name]) => name !== 'wind')
      .map(([name, value]) => {
        if (!name.trim()) throw new TypeError('weather names must not be empty')
        const setting = record(value, `weather.${name}`, ['chance'])
        if (typeof setting.chance !== 'number' || !Number.isFinite(setting.chance) ||
            setting.chance < 0 || setting.chance > 1) {
          throw new RangeError(`weather.${name}.chance must be between 0 and 1`)
        }
        return [name, { chance: setting.chance }] as const
      }),
  )
  if (!Object.values(weatherProfiles).some((setting) => setting.chance > 0)) {
    throw new RangeError('weather must contain at least one positive chance')
  }
  const weather: GameConfig['weather'] = Object.assign(weatherProfiles, { wind })
  if (typeof bots.enabled !== 'boolean') throw new TypeError('bots.enabled must be a boolean')
  if (!Array.isArray(bots.botNames) || bots.botNames.length === 0 ||
      bots.botNames.some((name: unknown) =>
        typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 21)) {
    throw new TypeError('bots.botNames must be a non-empty array of names of 1 to 21 characters')
  }
  if (typeof bots.respawnSeconds !== 'number' || !Number.isFinite(bots.respawnSeconds) ||
      bots.respawnSeconds < 0 || bots.respawnSeconds > 86400) {
    throw new RangeError('bots.respawnSeconds must be between 0 and 86400')
  }
  const fireRatePerSecond = positiveNumber(bots.fireRatePerSecond, 'bots.fireRatePerSecond')
  const chestRespawnSeconds = nonNegativeNumber(chests.respawnSeconds, 'worldRewards.chests.respawnSeconds')
  if (chestRespawnSeconds > 86400) {
    throw new RangeError('worldRewards.chests.respawnSeconds must not exceed 86400')
  }
  const rewardMin = integer(chests.rewardMin, 'worldRewards.chests.rewardMin', 0, 10000)
  const rewardMax = integer(chests.rewardMax, 'worldRewards.chests.rewardMax', 0, 10000)
  if (rewardMin > rewardMax) throw new RangeError('worldRewards.chests.rewardMin must not exceed worldRewards.chests.rewardMax')
  const rumBottlesCounts = integer(worldRewards.rumBottlesCounts, 'worldRewards.rumBottlesCounts', 0, 10000)
  const rumBottleRestoreHP = positiveNumber(worldRewards.rumBottleRestoreHP, 'worldRewards.rumBottleRestoreHP')
  const rumBottleRespawnAfterSeconds = nonNegativeNumber(
    worldRewards.rumBottleRespawnAfterSeconds, 'worldRewards.rumBottleRespawnAfterSeconds',
  )
  if (rumBottleRespawnAfterSeconds > 86400) {
    throw new RangeError('worldRewards.rumBottleRespawnAfterSeconds must not exceed 86400')
  }
  return {
    map: mapConfig,
    goldCount: integer(worldRewards.goldCount, 'worldRewards.goldCount', 0, 10000),
    worldRewards: {
      goldCount: integer(worldRewards.goldCount, 'worldRewards.goldCount', 0, 10000),
      diamondCount: integer(worldRewards.diamondCount, 'worldRewards.diamondCount', 0, 10000),
      diamondRespawnSeconds: integer(
        worldRewards.diamondRespawnSeconds, 'worldRewards.diamondRespawnSeconds', 0, 86400,
      ),
      rumBottlesCounts,
      rumBottleRestoreHP,
      rumBottleRespawnAfterSeconds,
      chests: {
        count: integer(chests.count, 'worldRewards.chests.count', 0, 10000),
        respawnSeconds: chestRespawnSeconds,
        rewardMin,
        rewardMax,
      },
    },
    ships: shipConfigs,
    weather,
    events: { hurricane: {
      count: integer(hurricane.count, 'events.hurricane.count', 0, 10000),
      rarity: hurricane.rarity,
      categoryUpTo: integer(hurricane.categoryUpTo, 'events.hurricane.categoryUpTo', 1, 5),
    }, iceberg: {
      count: integer(iceberg.count, 'events.iceberg.count', 0, 10000),
      rarity: iceberg.rarity,
      ttlSeconds: iceberg.ttlSeconds,
      ...(boundSpawn === undefined ? {} : { boundSpawn }),
    } },
    bots: {
      enabled: bots.enabled,
      count: integer(bots.count, 'bots.count', 0, 10000),
      respawnSeconds: bots.respawnSeconds,
      fireRatePerSecond,
      botNames: bots.botNames.map((name: string) => name.trim()),
    },
  }
}

function readConfig(path: URL, optional = false): unknown {
  let contents: string
  try {
    contents = readFileSync(path, 'utf8')
  } catch (error) {
    if (optional && error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  try {
    return JSON.parse(contents) as unknown
  } catch (error) {
    throw new Error(`Invalid JSON in ${path.href}`, { cause: error })
  }
}

function mergeConfig(base: unknown, override: unknown, path = ''): unknown {
  if (path.startsWith('ships.') && path.endsWith('.stages') && Array.isArray(base) && Array.isArray(override)) {
    return override.map((stage: unknown, index: number) => mergeConfig(base[index], stage, `${path}[${index}]`))
  }
  if (typeof base !== 'object' || base === null || Array.isArray(base) ||
      typeof override !== 'object' || override === null || Array.isArray(override)) {
    return override
  }
  const entries = new Map(Object.entries(base))
  for (const [key, value] of Object.entries(override)) {
    entries.set(key, entries.has(key) ? mergeConfig(entries.get(key), value, path ? `${path}.${key}` : key) : value)
  }
  return Object.fromEntries(entries)
}

export function loadGameConfig(
  path: URL = new URL('../game.config.json', import.meta.url),
  localPath: URL | null = new URL('./game.config.local.json', path),
): GameConfig {
  const base = readConfig(path)
  const local = localPath === null ? undefined : readConfig(localPath, true)
  return parseGameConfig(local === undefined ? base : mergeConfig(base, local))
}
