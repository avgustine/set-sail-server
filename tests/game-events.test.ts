import assert from 'node:assert/strict'
import test from 'node:test'
import { logPlayerConnected, logPlayerHit, logWeatherChanged } from '../src/logging/game-events.ts'
import { createWeatherSystem, weatherZoneChanges, type WeatherSnapshot } from '../src/game/weather/weather.ts'
import { Weather } from '../src/rooms/ocean/state.ts'

test('game events log structured player details and safely encode names', (t) => {
  const logged: string[] = []
  t.mock.method(console, 'info', (message: string) => { logged.push(message) })
  const attacker = { sessionId: 'player-a', name: 'A\nB' }
  const target = { sessionId: 'player-b', name: 'Sailor' }
  logPlayerConnected({ roomId: 'room-1', player: attacker, address: null })
  logPlayerHit({ roomId: 'room-1', attacker, target, remainingHealth: 75 })

  assert.equal(logged.length, 2)
  assert.ok(logged.every((line) => !line.includes('\n')))
  const connected = JSON.parse(logged[0])
  const hit = JSON.parse(logged[1])
  assert.equal(connected.event, 'player.connected')
  assert.equal(connected.address, null)
  assert.deepEqual(connected.player, attacker)
  assert.equal(hit.event, 'player.hit')
  assert.deepEqual(hit.attacker, attacker)
  assert.deepEqual(hit.target, target)
  assert.equal(hit.remainingHealth, 75)
  assert.ok(!Number.isNaN(Date.parse(hit.timestamp)))
})

test('weather logs include all grid points in bounded parts and report unchanged updates', (t) => {
  const logged: string[] = []
  t.mock.method(console, 'info', (message: string) => { logged.push(message) })
  const weather: WeatherSnapshot = {
    zoneSize: 40, previousSeed: 42, seed: 42, progress: 1,
    weights: new Map([['sunny', 1]]),
  }
  const details = { roomId: 'room-1', seed: weather.seed, zoneSize: weather.zoneSize }
  logWeatherChanged({
    ...details, initial: true, previousSeed: null, zones: weatherZoneChanges(weather, 320, true),
  })
  const parts = logged.map((line) => JSON.parse(line))
  assert.equal(parts.length, 2)
  assert.deepEqual(parts.map(({ part, lastPart, zones }) => [part, lastPart, zones.length]),
    [[1, false, 256], [2, true, 33]])
  assert.equal(parts[0].event, 'weather.initial')
  assert.equal(parts[0].roomId, 'room-1')
  assert.deepEqual(parts[0].zones[0], { x: -320, z: -320, from: null, to: 'sunny' })
  assert.ok(!Number.isNaN(Date.parse(parts[0].timestamp)))

  logged.length = 0
  logWeatherChanged({
    ...details, initial: false, previousSeed: weather.previousSeed,
    zones: weatherZoneChanges(weather, 320, false),
  })
  const unchanged = JSON.parse(logged[0])
  assert.equal(unchanged.event, 'weather.changed')
  assert.equal(unchanged.previousSeed, 42)
  assert.deepEqual(unchanged.zones, [])
  assert.equal(unchanged.lastPart, true)
})

test('a weather change logs the new targets once when the transition starts', (t) => {
  const logged: string[] = []
  t.mock.method(console, 'info', (message: string) => { logged.push(message) })
  const state = new Weather()
  const values = [0.5, 0.9999999999]
  const weather = createWeatherSystem(state, {
    sunny: { chance: 0.85 }, overcast: { chance: 0.1 }, rain: { chance: 0.15 },
  }, 0, () => {
    const value = values.shift()
    assert.notEqual(value, undefined)
    return value
  }, (initial) => logWeatherChanged({
    roomId: 'room-1', initial, seed: state.seed,
    previousSeed: initial ? null : state.previousSeed, zoneSize: state.zoneSize,
    zones: weatherZoneChanges(state, 120, initial),
  }))
  weather.update(89_999)
  assert.equal(logged.length, 1)
  weather.update(90_000)
  weather.update(95_000)
  assert.equal(logged.length, 2)
  const changed = JSON.parse(logged[1])
  assert.equal(changed.event, 'weather.changed')
  assert.equal(changed.previousSeed, 0x80000000)
  assert.equal(changed.seed, 0xffffffff)
  assert.ok(changed.zones.some((zone) =>
    zone.x === -40 && zone.z === 80 && zone.from === 'rain' && zone.to === 'sunny'))
})
