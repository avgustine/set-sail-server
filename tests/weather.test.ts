import assert from 'node:assert/strict'
import test from 'node:test'
import { createWeatherSystem, sampleWeatherAt, weatherZoneChanges, type WeatherSnapshot } from '../src/game/weather/weather.ts'
import { Weather } from '../src/rooms/ocean/state.ts'

test('weather changes every 90 seconds and transitions using server time', () => {
  const state = new Weather()
  const values = [0.25, 0.75, 0.5]
  const events: { initial: boolean, seed: number, previousSeed: number }[] = []
  const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 1000, () => {
    const value = values.shift()
    assert.notEqual(value, undefined)
    return value
  }, (initial) => events.push({ initial, seed: state.seed, previousSeed: state.previousSeed }))
  assert.equal(state.zoneSize, 40)
  assert.equal(state.seed, 0x40000000)
  assert.equal(state.previousSeed, state.seed)
  assert.equal(state.progress, 1)
  weather.update(90_999)
  assert.equal(state.seed, 0x40000000)
  assert.equal(events.length, 1)
  weather.update(91_000)
  assert.equal(state.previousSeed, 0x40000000)
  assert.equal(state.seed, 0xc0000000)
  assert.equal(state.progress, 0)
  weather.update(96_000)
  assert.equal(state.progress, 0.5)
  assert.deepEqual([...weather.sampleAt(12, -9)], [['sunny', 1]])
  weather.update(191_000)
  assert.equal(state.previousSeed, 0xc0000000)
  assert.equal(state.seed, 0x80000000)
  assert.equal(state.progress, 1)
  assert.deepEqual(events, [
    { initial: true, seed: 0x40000000, previousSeed: 0x40000000 },
    { initial: false, seed: 0xc0000000, previousSeed: 0x40000000 },
    { initial: false, seed: 0x80000000, previousSeed: 0xc0000000 },
  ])
})

test('weather uses relative weights and smoothly blends zones and changes', () => {
  const snapshot: WeatherSnapshot = {
    zoneSize: 40, previousSeed: 12, seed: 345, progress: 1,
    weights: new Map([['sunny', 0.85], ['overcast', 0.1], ['rain', 0.15], ['disabled', 0]]),
  }
  const counts = new Map<string, number>()
  for (let x = -25; x < 25; x++) {
    for (let z = -25; z < 25; z++) {
      const sample = sampleWeatherAt(snapshot, x * 40, z * 40)
      assert.equal(sample.size, 1)
      const name = [...sample.keys()][0]
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  assert.ok(Math.abs((counts.get('sunny') ?? 0) / 2500 - 0.85 / 1.1) < 0.04)
  assert.ok(Math.abs((counts.get('rain') ?? 0) / 2500 - 0.15 / 1.1) < 0.04)
  assert.equal(counts.has('disabled'), false)

  const a = sampleWeatherAt(snapshot, 17.5, -12.5)
  const same = sampleWeatherAt({ ...snapshot, weights: new Map([...snapshot.weights].reverse()) }, 17.5, -12.5)
  assert.deepEqual(a, same)
  assert.ok(Math.abs([...a.values()].reduce((sum, value) => sum + value, 0) - 1) < 1e-12)
  const nearby = sampleWeatherAt(snapshot, 17.501, -12.5)
  for (const name of snapshot.weights.keys()) {
    assert.ok(Math.abs((a.get(name) ?? 0) - (nearby.get(name) ?? 0)) < 0.001)
  }
  const old = sampleWeatherAt({ ...snapshot, progress: 0 }, 17.5, -12.5)
  const next = sampleWeatherAt(snapshot, 17.5, -12.5)
  const middle = sampleWeatherAt({ ...snapshot, progress: 0.5 }, 17.5, -12.5)
  for (const name of snapshot.weights.keys()) {
    assert.ok(Math.abs((middle.get(name) ?? 0) - ((old.get(name) ?? 0) + (next.get(name) ?? 0)) / 2) < 1e-12)
  }
})

test('weather snapshots have stable results for client implementations', () => {
  const snapshot: WeatherSnapshot = {
    zoneSize: 40, previousSeed: 0x80000000, seed: 0xffffffff, progress: 0.5,
    weights: new Map([['sunny', 0.85], ['overcast', 0.1], ['rain', 0.15]]),
  }
  assert.deepEqual([...sampleWeatherAt(snapshot, 40, 0)], [['overcast', 0.5], ['sunny', 0.5]])
  assert.deepEqual([...sampleWeatherAt(snapshot, -40, 80)], [['rain', 0.5], ['sunny', 0.5]])
  assert.deepEqual([...sampleWeatherAt(snapshot, 20, 20)], [['sunny', 0.875], ['overcast', 0.125]])
})

test('logged grid points reflect actual weather changes, including map edges', () => {
  const snapshot: WeatherSnapshot = {
    zoneSize: 40, previousSeed: 0x80000000, seed: 0xffffffff, progress: 0,
    weights: new Map([['sunny', 0.85], ['overcast', 0.1], ['rain', 0.15]]),
  }
  const initial = [...weatherZoneChanges(snapshot, 50, true)]
  assert.equal(initial.length, 25)
  assert.ok(initial.some((zone) => zone.x === -80 && zone.z === 80))
  assert.ok(initial.every((zone) => zone.from === null))
  const changed = [...weatherZoneChanges(snapshot, 50, false)]
  assert.ok(changed.length > 0)
  for (const point of initial) {
    const old = [...sampleWeatherAt({ ...snapshot, progress: 0 }, point.x, point.z).keys()][0]
    const next = [...sampleWeatherAt({ ...snapshot, progress: 1 }, point.x, point.z).keys()][0]
    const logged = changed.find((zone) => zone.x === point.x && zone.z === point.z)
    if (old === next) assert.equal(logged, undefined)
    else assert.deepEqual(logged, { x: point.x, z: point.z, from: old, to: next })
  }
  assert.deepEqual([...weatherZoneChanges({ ...snapshot, previousSeed: snapshot.seed }, 50, false)], [])
})
