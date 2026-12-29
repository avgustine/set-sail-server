import assert from 'node:assert/strict'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { getServerConfig } from '../src/config.ts'
import { loadGameConfig, parseGameConfig } from '../src/game-config.ts'

test('server uses local defaults and accepts an explicit address', () => {
  assert.deepEqual(getServerConfig({}), { host: '127.0.0.1', port: 2567 })
  assert.deepEqual(getServerConfig({ HOST: '0.0.0.0', PORT: '3000' }), { host: '0.0.0.0', port: 3000 })
  assert.equal(getServerConfig({ PORT: '0' }).port, 0)
})

test('server rejects invalid ports and empty hosts', () => {
  for (const port of ['', '-1', '1.5', '65536', 'abc', 'Infinity']) {
    assert.throws(() => getServerConfig({ PORT: port }), /PORT/)
  }
  assert.throws(() => getServerConfig({ HOST: '  ' }), /HOST/)
})

test('game config accepts zero counts and validates all settings', () => {
  const config = loadGameConfig(undefined, null)
  assert.deepEqual(parseGameConfig({
    ...config, worldRewards: {
      ...config.worldRewards,
      goldCount: 0,
      chests: { ...config.worldRewards.chests, count: 3, respawnSeconds: 0.5, rewardMin: 0, rewardMax: 5 },
    },
    goldCount: 0, map: { ...config.map, size: 40, islandsCount: 0, landCoverage: 0 },
    bots: { ...config.bots, enabled: true, count: 4, respawnSeconds: 0.5 },
  }), {
    map: { ...config.map, size: 40, islandsCount: 0, landCoverage: 0 },
    goldCount: 0, worldRewards: {
      ...config.worldRewards,
      goldCount: 0,
      chests: { ...config.worldRewards.chests, count: 3, respawnSeconds: 0.5, rewardMin: 0, rewardMax: 5 },
    },
    ships: config.ships, weather: config.weather, events: config.events,
    bots: { ...config.bots, enabled: true, count: 4, respawnSeconds: 0.5 },
  })

  for (const value of [
    { ...config, map: { ...config.map, size: 19 } },
    { ...config, map: { ...config.map, size: 10001 } },
    { ...config, map: { ...config.map, generation: 'preset' } },
    { ...config, map: { ...config.map, islandsCount: 101 } },
    { ...config, map: { ...config.map, landCoverage: -0.1 } },
    { ...config, map: { ...config.map, landCoverage: 0.6 } },
    { ...config, map: { ...config.map, islandsCount: 0 } },
    { ...config, map: { ...config.map, seed: -1 } },
    { ...config, worldRewards: { ...config.worldRewards, goldCount: -1 } },
    { ...config, worldRewards: { ...config.worldRewards, goldCount: 1.5 } },
    { ...config, worldRewards: { ...config.worldRewards, goldCount: 10001 } },
    { ...config, bots: { enabled: 'true', count: 0 } },
    { ...config, bots: { ...config.bots, respawnSeconds: -1 } },
    { ...config, bots: { ...config.bots, respawnSeconds: Infinity } },
    { ...config, bots: { ...config.bots, respawnSeconds: 86401 } },
    { ...config, bots: { ...config.bots, fireRatePerSecond: 0 } },
    { ...config, bots: { ...config.bots, fireRatePerSecond: -0.5 } },
    { ...config, bots: { ...config.bots, fireRatePerSecond: Infinity } },
    { ...config, bots: { ...config.bots, botNames: [] } },
    { ...config, bots: { ...config.bots, botNames: [' '] } },
    { ...config, bots: { ...config.bots, botNames: ['a'.repeat(22)] } },
    { ...config, bots: { ...config.bots, botNames: ['Zeus', 1] } },
    { ...config, bots: { ...config.bots, botNames: 'Zeus' } },
    { ...config, worldRewards: { ...config.worldRewards, chests: { ...config.worldRewards.chests, respawnSeconds: -1 } } },
    { ...config, worldRewards: { ...config.worldRewards, chests: { ...config.worldRewards.chests, rewardMin: -1 } } },
    { ...config, worldRewards: { ...config.worldRewards, chests: { ...config.worldRewards.chests, rewardMax: 1.5 } } },
    { ...config, worldRewards: { ...config.worldRewards, chests: { ...config.worldRewards.chests, rewardMax: 10001 } } },
    { ...config, worldRewards: { ...config.worldRewards, chests: { ...config.worldRewards.chests, rewardMin: 6, rewardMax: 5 } } },
    { ...config, unknown: 1 },
    { ...config, worldRewards: { ...config.worldRewards, chests: { ...config.worldRewards.chests, respawn: 2 } } },
  ]) assert.throws(() => parseGameConfig(value))
})

test('world rewards validate gold, diamonds, rum bottles and chest settings', () => {
  // Arrange
  const config = loadGameConfig(undefined, null)
  assert.equal(config.worldRewards.rumBottlesCounts, 10)
  assert.equal(config.worldRewards.rumBottleRestoreHP, 25)
  assert.equal(config.worldRewards.rumBottleRespawnAfterSeconds, 10)
  const worldRewards = {
    ...config.worldRewards, goldCount: 75, diamondCount: 12, diamondRespawnSeconds: 20,
  }

  // Act
  const parsed = parseGameConfig({ ...config, worldRewards })

  // Assert
  assert.deepEqual(parsed.worldRewards, worldRewards)
  assert.equal(parsed.goldCount, 75)
  for (const invalid of [
    { goldCount: -1 }, { goldCount: 1.5 },
    { diamondCount: -1 }, { diamondCount: 10001 },
    { diamondRespawnSeconds: -1 }, { diamondRespawnSeconds: 86401 },
    { rumBottlesCounts: -1 }, { rumBottlesCounts: 10001 }, { rumBottleRestoreHP: 0 },
    { rumBottleRestoreHP: Infinity }, { rumBottleRespawnAfterSeconds: -1 },
    { rumBottleRespawnAfterSeconds: 86401 },
  ]) {
    assert.throws(() => parseGameConfig({
      ...config, worldRewards: { ...worldRewards, ...invalid },
    }), /worldRewards/)
  }
  for (const invalid of [
    { count: -1 }, { respawnSeconds: 86401 }, { rewardMin: -1 }, { rewardMax: 10001 },
    { rewardMin: 11, rewardMax: 10 },
  ]) {
    assert.throws(() => parseGameConfig({
      ...config, worldRewards: {
        ...worldRewards, chests: { ...worldRewards.chests, ...invalid },
      },
    }), /worldRewards\.chests/)
  }
})

test('hurricane event settings validate independent probability and category bounds', () => {
  const config = loadGameConfig(undefined, null)
  assert.deepEqual(config.events.hurricane, { count: 2, rarity: 0.05, categoryUpTo: 5 })
  const withIcebergDefaults = (hurricane: unknown) => ({
    hurricane, iceberg: config.events.iceberg,
  })
  for (const setting of [
    { count: 0, rarity: 0, categoryUpTo: 1 }, { count: 3, rarity: 1, categoryUpTo: 5 },
  ]) {
    assert.deepEqual(
      parseGameConfig({ ...config, events: withIcebergDefaults(setting) }).events.hurricane, setting,
    )
  }
  for (const invalid of [
    { count: -1 }, { count: 1.5 }, { count: 10001 }, { rarity: -0.01 }, { rarity: 1.01 },
    { rarity: NaN }, { categoryUpTo: 0 }, { categoryUpTo: 6 }, { categoryUpTo: 1.5 }, { extra: true },
  ]) assert.throws(() => parseGameConfig({
    ...config, events: withIcebergDefaults({ ...config.events.hurricane, ...invalid }),
  }), /events\.hurricane/)
  assert.throws(() => parseGameConfig({ ...config, events: withIcebergDefaults(null) }), /events\.hurricane/)
})

test('iceberg event settings validate count, rarity and lifetime', () => {
  const config = loadGameConfig(undefined, null)
  assert.deepEqual(config.events.iceberg, { count: 0, rarity: 0.05, ttlSeconds: 20 })
  for (const setting of [
    { count: 0, rarity: 0, ttlSeconds: 1 }, { count: 2, rarity: 1, ttlSeconds: 20 },
    ...(['s', 'w', 'n', 'e'] as const).map((boundSpawn) => ({
      count: 2, rarity: 0.05, ttlSeconds: 20, boundSpawn,
    })),
  ]) {
    assert.deepEqual(
      parseGameConfig({
        ...config, events: { ...config.events, iceberg: setting },
      }).events.iceberg,
      setting,
    )
  }
  for (const invalid of [
    { count: -1 }, { count: 1.5 }, { count: 10001 }, { rarity: -0.01 }, { rarity: 1.01 },
    { rarity: NaN }, { ttlSeconds: 0 }, { ttlSeconds: -1 }, { ttlSeconds: Infinity },
    { ttlSeconds: 86401 }, { extra: true },
    { boundSpawn: 'north' }, { boundSpawn: '' }, { boundSpawn: null },
  ]) {
    assert.throws(() => parseGameConfig({
      ...config, events: {
        ...config.events, iceberg: { ...config.events.iceberg, ...invalid },
      },
    }), /events\.iceberg/)
  }
  assert.throws(() => parseGameConfig({
    ...config, events: { ...config.events, iceberg: null },
  }), /events\.iceberg/)
})

test('ship stages require three ordered thresholds and valid speed and cannons', () => {
  const config = loadGameConfig(undefined, null)
  const stages = config.ships.sailShip.stages
  const withStages = (value: unknown) => ({
    ...config, ships: { ...config.ships, sailShip: { ...config.ships.sailShip, stages: value } },
  })
  assert.deepEqual(parseGameConfig(withStages(stages)).ships.sailShip.stages, stages)
  for (const invalid of [
    [], stages.slice(0, 2), [...stages, stages[2]],
    stages.map((stage, i) => i === 0 ? { ...stage, goldRequired: 1 } : stage),
    stages.map((stage, i) => i === 1 ? { ...stage, goldRequired: 0 } : stage),
    stages.map((stage, i) => i === 2 ? { ...stage, goldRequired: 24 } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, speed: -1 } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, speed: Infinity } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, acceleration: 0 } : stage),
    stages.map((stage, i) => i === 1 ? { ...stage, deceleration: -1 } : stage),
    stages.map((stage, i) => i === 2 ? { ...stage, turnSpeed: Infinity } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, cannons: 0 } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, cannons: 1.5 } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, cannons: 101 } : stage),
    stages.map((stage, i) => i === 0 ? { ...stage, extra: true } : stage),
  ]) assert.throws(() => parseGameConfig(withStages(invalid)), /ships\.sailShip/)
  assert.equal(parseGameConfig(withStages(stages.map((stage, i) => i === 0 ? { ...stage, speed: 0 } : stage)))
    .ships.sailShip.stages[0]?.speed, 0)
})

test('motor boat stages validate machine guns and missile launcher configuration', () => {
  const config = loadGameConfig(undefined, null)
  const stages = config.ships.motorBoat.stages
  const withStages = (value: unknown) => ({
    ...config, ships: { ...config.ships, motorBoat: { ...config.ships.motorBoat, stages: value } },
  })

  assert.deepEqual(parseGameConfig(withStages(stages)).ships.motorBoat.stages, stages)
  assert.equal(config.ships.motorBoat.windResponse, 0.2)
  assert.equal(config.ships.motorBoat.minionUpgradePriceDiamonds, 10)
  for (const invalid of [
    stages.map((stage, index) => index === 0 ? { ...stage, machineGuns: 0 } : stage),
    stages.map((stage, index) => index === 0 ? { ...stage, machineGuns: 1.5 } : stage),
    stages.map((stage, index) => index === 2 ? { ...stage, missileLauncher: 0 } : stage),
    stages.map((stage, index) => index === 2 ? { ...stage, missileLauncher: undefined } : stage),
    stages.map((stage, index) => index === 1 ? { ...stage, missileLauncher: 1 } : stage),
    stages.map((stage, index) => index === 0 ? { ...stage, cannons: 1 } : stage),
    stages.map((stage, index) => index === 1 ? { ...stage, extra: true } : stage),
  ]) assert.throws(() => parseGameConfig(withStages(invalid)), /ships\.motorBoat/)
})

test('minion prices default and validate configured values', () => {
  // Arrange
  const config = loadGameConfig(undefined, null)
  const withPrices = (basicMinionPriceGold: unknown, minionUpgradePriceDiamonds: unknown) => ({
    ...config, ships: {
      ...config.ships, sailShip: {
        ...config.ships.sailShip, basicMinionPriceGold, minionUpgradePriceDiamonds,
      }
    },
  })
  const invalidPrices = [-1, 1.5, Infinity, '50', Number.MAX_SAFE_INTEGER + 1]

  // Act
  const defaultUpgradePrice = parseGameConfig({
    ...config, ships: {
      ...config.ships, sailShip: {
        ...config.ships.sailShip, minionUpgradePriceDiamonds: undefined,
      }
    },
  })
  const free = parseGameConfig(withPrices(0, 0))
  const custom = parseGameConfig(withPrices(25, 7))

  // Assert
  assert.equal(config.ships.sailShip.basicMinionPriceGold, 50)
  assert.equal(config.ships.sailShip.minionUpgradePriceDiamonds, 5)
  assert.equal(defaultUpgradePrice.ships.sailShip.minionUpgradePriceDiamonds, 5)
  assert.equal(free.ships.sailShip.basicMinionPriceGold, 0)
  assert.equal(free.ships.sailShip.minionUpgradePriceDiamonds, 0)
  assert.equal(custom.ships.sailShip.basicMinionPriceGold, 25)
  assert.equal(custom.ships.sailShip.minionUpgradePriceDiamonds, 7)
  for (const price of invalidPrices) {
    assert.throws(() => parseGameConfig(withPrices(price, 5)), /ships\.sailShip\.basicMinionPriceGold/)
    assert.throws(() => parseGameConfig(withPrices(50, price)), /ships\.sailShip\.minionUpgradePriceDiamonds/)
  }
})

test('weather config accepts named chances and rejects invalid entries', () => {
  const config = loadGameConfig(undefined, null)
  const weather = { wind: config.weather.wind, sunny: { chance: 0.85 }, fog: { chance: 0.15 } }
  assert.deepEqual(parseGameConfig({ ...config, weather }).weather, weather)
  assert.deepEqual(parseGameConfig({
    ...config, weather: { ...weather, wind: { ...weather.wind, strategy: ['sw', 'ne'] } },
  }).weather.wind.strategy, ['sw', 'ne'])
  const withDefaultWind = (weather: unknown) =>
    typeof weather === 'object' && weather !== null && !Array.isArray(weather)
      ? Object.assign({ wind: config.weather.wind }, weather)
      : weather
  for (const weather of [
    'sunny', [], {}, { sunny: { chance: 0 }, rain: { chance: 0 } },
    { ' ': { chance: 0.5 } }, { rain: null },
    { rain: {} }, { rain: { chance: -0.1 } }, { rain: { chance: 1.1 } },
    { rain: { chance: NaN } }, { rain: { chance: '0.5' } },
    { rain: { chance: 0.5, extra: true } },
  ]) {
    assert.throws(() => parseGameConfig({ ...config, weather: withDefaultWind(weather) }), /weather/)
  }
  for (const wind of [
    null, {},
    { ...config.weather.wind, chance: -0.1 },
    { ...config.weather.wind, chance: 1.1 },
    { ...config.weather.wind, strengthUpToMS: 0 },
    { ...config.weather.wind, strategy: 'west' },
    { ...config.weather.wind, strategy: [] },
    { ...config.weather.wind, strategy: ['sw', 'south'] },
    { ...config.weather.wind, extra: true },
  ]) {
    assert.throws(() => parseGameConfig({
      ...config, weather: {
        sunny: { chance: 1 },
        wind,
      },
    }), /weather\.wind/)
  }
})

test('local config overrides nested settings and validates the merged result', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'set-sail-local-config-'))
  const basePath = join(directory, 'game.config.json')
  const localPath = join(directory, 'game.config.local.json')
  t.after(async () => {
    await rm(localPath, { force: true })
    await rm(basePath, { force: true })
    await rmdir(directory)
  })
  const base = loadGameConfig(undefined, null)
  await writeFile(basePath, JSON.stringify(base))
  const baseUrl = pathToFileURL(basePath)
  assert.deepEqual(loadGameConfig(baseUrl), base)

  const stages = base.ships.sailShip.stages.map((stage) => ({ ...stage, speed: stage.speed / 2 }))
  await writeFile(localPath, JSON.stringify({
    worldRewards: {
      goldCount: 0, chests: { count: 2 },
    }, weather: { rain: { chance: 0 }, fog: { chance: 0.3 } },
    ships: { sailShip: { stages } },
  }))
  const config = loadGameConfig(baseUrl)
  assert.equal(config.goldCount, 0)
  assert.equal(config.worldRewards.goldCount, 0)
  assert.deepEqual(config.worldRewards.chests, { ...base.worldRewards.chests, count: 2 })
  assert.deepEqual(config.weather, { ...base.weather, rain: { chance: 0 }, fog: { chance: 0.3 } })
  assert.deepEqual(config.bots, base.bots)
  assert.deepEqual(config.ships.sailShip.stages, stages)
  assert.deepEqual(loadGameConfig(baseUrl, null), base)

  await writeFile(localPath, JSON.stringify({ bots: { enabled: true, count: 2, respawnSeconds: 3 } }))
  assert.deepEqual(loadGameConfig(baseUrl).bots, { ...base.bots, enabled: true, count: 2, respawnSeconds: 3 })

  await writeFile(localPath, JSON.stringify({ bots: { botNames: [' Zeus ', 'Hera'] } }))
  assert.deepEqual(loadGameConfig(baseUrl).bots.botNames, ['Zeus', 'Hera'])

  await writeFile(localPath, JSON.stringify({
    ships: { sailShip: { stages: base.ships.sailShip.stages.map(({ goldRequired, speed, cannons }) =>
      ({ goldRequired, speed, cannons })) } },
  }))
  assert.deepEqual(loadGameConfig(baseUrl).ships.sailShip.stages, base.ships.sailShip.stages)

  for (const local of [
    { worldRewards: { chests: { rewardMin: base.worldRewards.chests.rewardMax + 1 } } },
    { worldRewards: { chests: { count: -1 } } },
    { worldRewards: { chests: null } },
    { ships: { sailShip: { stages: [{ speed: 2 }] } } },
    { extra: 1 },
    [],
    null,
  ]) {
    await writeFile(localPath, JSON.stringify(local))
    assert.throws(() => loadGameConfig(baseUrl))
  }
  await writeFile(localPath, '{invalid')
  assert.throws(() => loadGameConfig(baseUrl), /Invalid JSON.*game\.config\.local\.json/)
  assert.throws(() => loadGameConfig(baseUrl, pathToFileURL(`${directory}/`)), /EISDIR/)
  await rm(basePath)
  assert.throws(() => loadGameConfig(baseUrl), /ENOENT/)
})
