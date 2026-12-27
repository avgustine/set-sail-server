import assert from 'node:assert/strict'
import test from 'node:test'
import { createFireSystem } from '../src/game/weather/fire.ts'
import { createLightningSystem } from '../src/game/weather/lightning.ts'
import { sampleWeatherAt, type WeatherSnapshot } from '../src/game/weather/weather.ts'

const storm: WeatherSnapshot = {
  zoneSize: 40, previousSeed: 0, seed: 1, progress: 1, weights: new Map([['thunderstorm', 1]]),
}

test('burn damage ticks once per second and repeated strikes extend the remaining time', () => {
  const player = { health: 100, burning: false }
  const players = new Map([['ship', player]])
  const health: number[] = []
  const fire = createFireSystem(players, (_id, remaining) => health.push(remaining))
  fire.ignite('ship', 0)
  fire.update(999)
  assert.equal(player.health, 100)
  assert.equal(player.burning, true)
  fire.update(1000)
  assert.equal(player.health, 95)
  fire.ignite('ship', 1500)
  fire.update(5000)
  assert.equal(player.health, 75)
  assert.equal(player.burning, true)
  fire.update(9999)
  assert.equal(player.health, 55)
  fire.update(10000)
  assert.equal(player.health, 50)
  assert.equal(player.burning, false)
  fire.update(20000)
  assert.equal(health.length, 10)
  fire.ignite('ship', 21000)
  fire.removePlayer('ship')
  fire.update(30000)
  assert.equal(player.health, 50)
})

test('fatal burn stops damage immediately and allows the death handler to remove the player', () => {
  const player = { health: 7, burning: false }
  const players = new Map([['ship', player]])
  const health: number[] = []
  const fire = createFireSystem(players, (id, remaining) => {
    health.push(remaining)
    if (remaining === 0) {
      fire.removePlayer(id)
      players.delete(id)
    }
  })
  fire.ignite('ship', 0)
  fire.update(5000)
  assert.deepEqual(health, [2, 0])
  assert.equal(player.burning, false)
  assert.equal(players.size, 0)
})

test('lightning occurs only in storms, within the map, and tests the rotated ship hull', () => {
  const player = { x: 20, z: 20, angle: Math.PI / 2, scale: 1, health: 100 }
  const players = new Map([['ship', player]])
  const strikes: { x: number, z: number, targetId: string | null }[] = []
  const dry = { ...storm, weights: new Map([['sunny', 1]]) }
  const noStorm = createLightningSystem(players, dry, 120, (strike) => strikes.push(strike), () => 0.5)
  noStorm.update(0)
  noStorm.update(4500)
  assert.deepEqual(strikes, [])

  const lightning = createLightningSystem(players, storm, 120, (strike) => strikes.push(strike), () => 0.5)
  lightning.update(0)
  lightning.update(3249)
  assert.equal(strikes.length, 0)
  lightning.update(3250)
  assert.equal(strikes.length, 1)
  const first = strikes[0]
  assert.ok(first.x >= 0 && first.x <= 40 && first.z >= 0 && first.z <= 40)
  assert.equal(first.targetId, null)
  player.x = first.x + Math.sin(player.angle) * 0.5
  player.z = first.z + Math.cos(player.angle) * 0.5
  lightning.update(6500)
  assert.equal(strikes[1].targetId, 'ship')
})

test('larger ships are struck more often according to hull area', () => {
  function countHits(scale: number): number {
    let seed = 123456789
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const players = new Map([['ship', { x: -10, z: -10, angle: 0, scale, health: 100 }]])
    let hits = 0
    const lightning = createLightningSystem(players, storm, 20, (strike) => {
      assert.ok(strike.x >= -20 && strike.x <= 0 && strike.z >= -20 && strike.z <= 0)
      if (strike.targetId === 'ship') hits++
    }, random)
    lightning.update(0)
    for (let i = 1; i <= 10000; i++) lightning.update(i * 7001)
    return hits
  }
  const small = countHits(1)
  const large = countHits(2)
  assert.ok(small > 100)
  assert.ok(large > small * 3 && large < small * 5)
})

test('storm transitions affect strike timing and positions without leaving the map', () => {
  const mixed: WeatherSnapshot = {
    zoneSize: 40, previousSeed: 0, seed: 1, progress: 0.5,
    weights: new Map([['sunny', 0.5], ['thunderstorm', 0.5]]),
  }
  const cells = Array.from({ length: 8 }, (_, x) => Array.from({ length: 8 }, (_, z) => ({
    x: (x - 4) * 40 + 20, z: (z - 4) * 40 + 20,
  }))).flat()
  const point = cells.find(({ x, z }) => {
    const intensity = sampleWeatherAt(mixed, x, z).get('thunderstorm') ?? 0
    return intensity > 0 && intensity < 1
  })
  assert.ok(point)
  const intensity = sampleWeatherAt(mixed, point.x, point.z).get('thunderstorm')!
  const due = 2000 + 5000 * 0.5 ** (0.5 + 1.5 * intensity)
  const players = new Map([['ship', { ...point, angle: 0, scale: 1, health: 100 }]])
  const strikes: { x: number, z: number }[] = []
  const lightning = createLightningSystem(players, mixed, 160, (strike) => strikes.push(strike), () => 0.5)
  lightning.update(0)
  lightning.update(due - 0.001)
  assert.equal(strikes.length, 0)
  lightning.update(due + 0.001)
  assert.equal(strikes.length, 1)
  assert.ok(Math.abs(strikes[0].x) <= 160 && Math.abs(strikes[0].z) <= 160)
  assert.ok((sampleWeatherAt(mixed, strikes[0].x, strikes[0].z).get('thunderstorm') ?? 0) > 0)
})

test('hurricane lightning samples the actual storm ring and never strikes the calm eye', () => {
  let seed = 123456789
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const hurricane = {
    x: 20, z: 20, eyeRadius: 50, wallRadius: 60, outerRadius: 80, phase: 0, angularVelocity: 0.16, category: 1,
  }
  const overlapping = { ...hurricane, x: 22 }
  const weather = { ...storm, weights: new Map([['sunny', 1]]),
    hurricanes: new Map([['a', hurricane], ['b', overlapping]]) }
  const players = new Map([['ship', { x: 20, z: 20, angle: 0, scale: 1, health: 100 }]])
  const strikes: { x: number, z: number }[] = []
  const lightning = createLightningSystem(players, weather, 120, (strike) => strikes.push(strike), random)
  lightning.update(0)
  for (let i = 1; i <= 20; i++) lightning.update(i * 7001)
  assert.equal(strikes.length, 0)

  hurricane.eyeRadius = 2
  hurricane.wallRadius = 4
  hurricane.outerRadius = 5
  overlapping.eyeRadius = 2
  overlapping.wallRadius = 4
  overlapping.outerRadius = 5
  for (let i = 21; i <= 120; i++) lightning.update(i * 7001)
  assert.ok(strikes.length > 50)
  for (const strike of strikes) {
    assert.ok(Math.hypot(strike.x - 20, strike.z - 20) > 1.4)
    assert.ok((sampleWeatherAt(weather, strike.x, strike.z).get('thunderstorm') ?? 0) > 0)
  }
})

test('hurricane category shortens lightning intervals without changing ordinary storms', () => {
  const player = new Map([['ship', { x: 20, z: 20, angle: 0, scale: 1, health: 100 }]])
  const hurricane = { x: -10, z: 20, eyeRadius: 20, wallRadius: 40, outerRadius: 65,
    phase: 0, angularVelocity: 0.16, category: 1 }
  function firstStrike(category?: number): number {
    let count = 0
    const weather = category === undefined ? storm : {
      ...storm, hurricanes: new Map([['h', { ...hurricane, category }]]),
    }
    const lightning = createLightningSystem(player, weather, 120, () => count++, () => 0.5)
    lightning.update(0)
    for (let time = 1; time <= 7000; time++) {
      lightning.update(time)
      if (count) return time
    }
    throw new Error('No strike')
  }
  const ordinary = firstStrike()
  const weak = firstStrike(1)
  const strong = firstStrike(5)
  assert.equal(ordinary, 3250)
  assert.ok(strong < weak && weak < ordinary)
})

test('a distant hurricane does not alter ordinary storm strike timing or sampling', () => {
  const players = new Map([['ship', { x: 20, z: 20, angle: 0, scale: 1, health: 100 }]])
  const distant = { x: 200, z: 200, eyeRadius: 20, wallRadius: 40, outerRadius: 65,
    phase: 0, angularVelocity: 0.8, category: 5 }
  const events: { x: number, z: number, targetId: string | null }[][] = [[], []]
  for (const [index, weather] of [storm, { ...storm, hurricanes: new Map([['distant', distant]]) }].entries()) {
    const lightning = createLightningSystem(players, weather, 300, (strike) => events[index].push(strike), () => 0.5)
    lightning.update(0)
    lightning.update(3250)
  }
  assert.equal(events[0].length, 1)
  assert.deepEqual(events[1], events[0])
})
