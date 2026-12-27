import assert from 'node:assert/strict'
import test from 'node:test'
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
  const config = loadGameConfig()
  assert.deepEqual(parseGameConfig({
    ...config, goldCount: 0, mapSize: 40,
    chests: { count: 3, respawnSeconds: 0.5, rewardMin: 0, rewardMax: 5 },
    bots: { enabled: true, count: 4 },
  }), {
    mapSize: 40, goldCount: 0, weather: config.weather,
    chests: { count: 3, respawnSeconds: 0.5, rewardMin: 0, rewardMax: 5 },
    bots: { enabled: true, count: 4 },
  })
  for (const value of [
    { ...config, mapSize: 19 },
    { ...config, mapSize: 10001 },
    { ...config, goldCount: -1 },
    { ...config, goldCount: 1.5 },
    { ...config, goldCount: 10001 },
    { ...config, bots: { enabled: 'true', count: 0 } },
    { ...config, chests: { ...config.chests, respawnSeconds: -1 } },
    { ...config, chests: { ...config.chests, rewardMin: -1 } },
    { ...config, chests: { ...config.chests, rewardMax: 1.5 } },
    { ...config, chests: { ...config.chests, rewardMax: 10001 } },
    { ...config, chests: { ...config.chests, rewardMin: 6, rewardMax: 5 } },
    { ...config, unknown: 1 },
    { ...config, chests: { ...config.chests, respawn: 2 } },
  ]) assert.throws(() => parseGameConfig(value))
})

test('weather config accepts named chances and rejects invalid entries', () => {
  const config = loadGameConfig()
  const weather = { sunny: { chance: 0.85 }, fog: { chance: 0.15 } }
  assert.deepEqual(parseGameConfig({ ...config, weather }).weather, weather)
  for (const weather of [
    'sunny', [], {}, { sunny: { chance: 0 }, rain: { chance: 0 } },
    { ' ': { chance: 0.5 } }, { rain: null },
    { rain: {} }, { rain: { chance: -0.1 } }, { rain: { chance: 1.1 } },
    { rain: { chance: NaN } }, { rain: { chance: '0.5' } },
    { rain: { chance: 0.5, extra: true } },
  ]) {
    assert.throws(() => parseGameConfig({ ...config, weather }), /weather/)
  }
})
