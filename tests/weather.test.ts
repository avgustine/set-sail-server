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

test('wind rolls with each weather change and obeys configured direction and speed limits', () => {
  const state = new Weather()
  const values = [0.25, 0.2, 0.6, 0.5, 0.9, 0.8]
  const weather = createWeatherSystem(
    state, { sunny: { chance: 1 } }, 0,
    () => {
      const value = values.shift()
      if (value === undefined) throw new Error('Unexpected random draw')
      return value
    },
    undefined, undefined,
    { chance: 0.5, strategy: ['sw', 'ne'], strengthUpToMS: 12 },
  )

  assert.equal(state.windDirection, 'ne')
  assert.equal(state.windSpeedMS, 6.5)
  weather.update(90_000)
  assert.equal(state.windDirection, 'calm')
  assert.equal(state.windSpeedMS, 0)
  assert.equal(values.length, 0)
})

test('debug wind forces calm or maximum speed using only configured directions', () => {
  const state = new Weather()
  const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 0, () => 0.5, undefined, undefined, {
    chance: 0, strategy: ['sw', 'ne'], strengthUpToMS: 12,
  })

  weather.setDebugWind('max')
  assert.equal(state.windDirection, 'ne')
  assert.equal(state.windSpeedMS, 12)
  weather.setDebugWind('calm')
  assert.equal(state.windDirection, 'calm')
  assert.equal(state.windSpeedMS, 0)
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

test('a hurricane smoothly blends a sunny eye and storm wall with background weather', () => {
  const hurricane = {
    x: 10, z: -20, eyeRadius: 20, wallRadius: 40, outerRadius: 65, phase: 0, angularVelocity: 0.16, category: 1,
  }
  const snapshot: WeatherSnapshot = {
    zoneSize: 40, previousSeed: 0, seed: 0, progress: 1, weights: new Map([['rain', 1]]),
    hurricanes: new Map([['first', hurricane]]),
  }
  for (const [radius, sunny, storm, rain] of [
    [0, 1, 0, 0], [14, 1, 0, 0], [17, 0.5, 0.5, 0],
    [20, 0, 1, 0], [40, 0, 1, 0], [52.5, 0, 0.5, 0.5], [65, 0, 0, 1], [90, 0, 0, 1],
  ] as const) {
    const sample = sampleWeatherAt(snapshot, hurricane.x + radius, hurricane.z)
    for (const [name, expected] of [['sunny', sunny], ['thunderstorm', storm], ['rain', rain]] as const) {
      assert.ok(Math.abs((sample.get(name) ?? 0) - expected) < 1e-12, `${radius}: ${name}`)
    }
    assert.ok(Math.abs([...sample.values()].reduce((sum, weight) => sum + weight, 0) - 1) < 1e-12)
    assert.ok([...sample.values()].every((weight) => weight >= 0))
  }
  const inactive = { ...snapshot, hurricanes: new Map() }
  assert.deepEqual([...sampleWeatherAt(inactive, 10, -20)], [['rain', 1]])
  const stormBackground = { ...snapshot, weights: new Map([['thunderstorm', 1]]) }
  assert.deepEqual([...sampleWeatherAt(stormBackground, 10, -20)], [['sunny', 1]])
})

test('spawning a hurricane uses the requested center until the next weather refresh', () => {
  const state = new Weather()
  const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 0, () => 0.5)
  assert.equal(state.hurricanes.size, 0)
  weather.spawnHurricane(-12, 34, 0)
  weather.update(89_000)
  const hurricane = [...state.hurricanes.values()][0]
  assert.deepEqual(
    [hurricane.x, hurricane.z, hurricane.eyeRadius, hurricane.wallRadius, hurricane.outerRadius],
    [-12, 34, 20, 40, 65],
  )
  assert.equal(weather.sampleAt(-12, 34).get('sunny'), 1)
  assert.equal(weather.sampleAt(18, 34).get('thunderstorm'), 1)
  weather.update(90_000)
  assert.equal(state.hurricanes.size, 0)
})

test('hurricane rotation uses elapsed server time, wraps and resets on replacement', () => {
  const state = new Weather()
  const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 1000, () => 0.5)
  weather.update(2000)
  assert.equal(state.hurricanes.size, 0)

  weather.spawnHurricane(1, 2, 2500)
  let hurricane = [...state.hurricanes.values()][0]
  assert.equal(hurricane.phase, 0)
  assert.equal(hurricane.angularVelocity, 0.16)
  weather.update(3500)
  assert.equal(hurricane.phase, 0.16)
  weather.update(2500 + (2 * Math.PI + 0.5) / 0.16 * 1000)
  assert.ok(Math.abs(hurricane.phase - 0.5) < 1e-12)

  weather.spawnHurricane(-3, 4, 50_000)
  assert.equal(state.hurricanes.size, 1)
  hurricane = [...state.hurricanes.values()][0]
  assert.equal(hurricane.phase, 0)
  weather.update(50_500)
  assert.equal(hurricane.phase, 0.08)
})

test('natural hurricanes roll each slot and all events expire at refresh', () => {
  const state = new Weather()
  const values = [0.5, 0.01, 0, 0.25, 0, 0.99, 0.02, 0.75, 0.999, 0.999,
    0.6, 0.5, 0.99, 0.99, 0.99]
  const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 1000, () => {
    const value = values.shift()
    assert.notEqual(value, undefined)
    return value
  }, undefined, { hurricane: { count: 3, rarity: 0.05, categoryUpTo: 5 }, worldHalfSize: 100 })
  assert.equal(state.hurricanes.size, 2)
  const original = [...state.hurricanes]
  assert.deepEqual(original.map(([, h]) => [h.x, h.z, h.category, h.angularVelocity]),
    [[-100, -50, 1, 0.16], [50, 99.8, 5, 0.8]])
  weather.update(2000)
  assert.deepEqual(original.map(([, h]) => h.phase), [0.16, 0.8])
  weather.spawnHurricane(10, 20, 2500)
  assert.equal(state.hurricanes.size, 3)
  assert.equal([...state.hurricanes.values()].find((h) => h.x === 10)!.category, 4)
  weather.update(91_000)
  assert.equal(state.hurricanes.size, 0)
  assert.ok(original.every(([id]) => !state.hurricanes.has(id)))
  assert.equal(values.length, 0)
})

test('debug hurricanes respect capacity, replace only one event and allow a zero-count override', () => {
  for (const count of [0, 1, 2]) {
    const state = new Weather()
    const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 0, () => 0.75,
      undefined, { hurricane: { count, rarity: 1, categoryUpTo: 4 }, worldHalfSize: 120 })
    const ids = [...state.hurricanes.keys()]
    weather.spawnHurricane(9, 10, 1000)
    assert.equal(state.hurricanes.size, Math.max(1, count))
    assert.equal(ids.filter((id) => !state.hurricanes.has(id)).length, count > 0 ? 1 : 0)
    const debug = [...state.hurricanes].find(([, h]) => h.x === 9)!
    assert.equal(debug[1].category, 4)
    weather.spawnHurricane(11, 12, 1500)
    assert.equal(state.hurricanes.size, Math.max(1, count))
    assert.equal(state.hurricanes.has(debug[0]), false)
    weather.update(90_000)
    assert.equal(state.hurricanes.size, count)
    assert.ok([...state.hurricanes.values()].every((h) => h.x !== 11))
  }
})

test('zero and certain rarity respectively spawn no hurricanes and fill all slots on every generation', () => {
  for (const [rarity, expected] of [[0, 0], [1, 3]] as const) {
    const state = new Weather()
    const weather = createWeatherSystem(state, { sunny: { chance: 1 } }, 0, () => 0.5,
      undefined, { hurricane: { count: 3, rarity, categoryUpTo: 3 }, worldHalfSize: 120 })
    assert.equal(state.hurricanes.size, expected)
    const ids = [...state.hurricanes.keys()]
    weather.update(90_000)
    assert.equal(state.hurricanes.size, expected)
    assert.ok(ids.every((id) => !state.hurricanes.has(id)))
    assert.ok([...state.hurricanes.values()].every((h) => h.category === 2 && h.phase === 0))
  }
})

test('overlapping hurricanes compose smoothly and order-independently, with eyes suppressing walls', () => {
  const a = { x: 0, z: 0, eyeRadius: 20, wallRadius: 40, outerRadius: 65,
    phase: 0, angularVelocity: 0.16, category: 1 }
  const b = { ...a, x: 34, category: 5 }
  const weather: WeatherSnapshot = { zoneSize: 40, previousSeed: 0, seed: 0, progress: 1,
    weights: new Map([['rain', 1]]), hurricanes: new Map([['a', a], ['b', b]]) }
  assert.deepEqual([...sampleWeatherAt(weather, 0, 0)], [['sunny', 1]])
  const forward = sampleWeatherAt(weather, 17, 0)
  assert.ok(Math.abs(forward.get('sunny')! - 0.75) < 1e-12)
  assert.ok(Math.abs(forward.get('thunderstorm')! - 0.25) < 1e-12)
  assert.deepEqual(forward, sampleWeatherAt({ ...weather, hurricanes: new Map([['b', b], ['a', a]]) }, 17, 0))
  const wallOverlap = { ...weather, hurricanes: new Map([
    ['a', { ...a, x: -52.5 }], ['b', { ...b, x: 52.5 }],
  ]) }
  assert.deepEqual([...sampleWeatherAt(wallOverlap, 0, 0)], [['rain', 0.25], ['thunderstorm', 0.75]])
  const edge = sampleWeatherAt(weather, 17.001, 0)
  for (const name of ['sunny', 'thunderstorm', 'rain']) {
    assert.ok(Math.abs((edge.get(name) ?? 0) - (forward.get(name) ?? 0)) < 0.001)
  }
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
