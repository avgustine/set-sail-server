import { clampShipPosition, targetHeading, type MotionCommand } from '../movement.ts'
import {
  chestBox, EPSILON, movingCircleCollision, sameFleet, shipBox, sweep,
  type CircleObstacle, type CollisionShip, type Point,
} from './geometry.ts'
import { rotateShip } from './rotation.ts'

interface MovingShip {
  ship: CollisionShip
  command: MotionCommand | undefined
  dx: number
  dz: number
  windDx: number
  windDz: number
}

interface Contact {
  time: number
  normal: Point
  first: MovingShip
  second?: MovingShip
}

function resolveContact(contact: Contact): void {
  const { first, second, normal } = contact
  const firstSpeed = first.dx * normal.x + first.dz * normal.z
  const secondSpeed = second ? second.dx * normal.x + second.dz * normal.z : 0
  if (firstSpeed <= secondSpeed + EPSILON) return
  let firstTarget: number
  let secondTarget: number
  if (!second) {
    firstTarget = 0
    secondTarget = 0
  } else if (firstSpeed > 0 && secondSpeed < 0) {
    firstTarget = 0
    secondTarget = 0
  } else if (firstSpeed > 0) {
    firstTarget = secondSpeed
    secondTarget = secondSpeed
  } else {
    firstTarget = firstSpeed
    secondTarget = firstSpeed
  }
  first.dx += (firstTarget - firstSpeed) * normal.x
  first.dz += (firstTarget - firstSpeed) * normal.z
  if (second) {
    second.dx += (secondTarget - secondSpeed) * normal.x
    second.dz += (secondTarget - secondSpeed) * normal.z
  }
}

export function moveShips(
  players: ReadonlyMap<string, CollisionShip>, chests: Iterable<Point>,
  inputs: ReadonlyMap<string, MotionCommand>, delta: number, worldHalfSize: number,
  circles: readonly CircleObstacle[] = [],
): void {
  const ordered = [...players].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const ships = ordered.map(([, ship]) => ship)
  const obstacles = [...chests]
  for (const [id, ship] of ordered) {
    const input = inputs.get(id)
    if (!input) continue
    const angle = targetHeading(ship.angle, input.movement, input.turnSpeed, delta)
    rotateShip(ship, angle, ships, obstacles, worldHalfSize, circles)
  }
  const moving: MovingShip[] = ordered.map(([id, ship]) => {
    const input = inputs.get(id)
    const distance = input ? input.speed * delta : 0
    const windDx = (input?.windVelocity?.x ?? 0) * delta
    const windDz = (input?.windVelocity?.z ?? 0) * delta
    return {
      ship, command: input,
      dx: -Math.sin(ship.angle) * distance + windDx,
      dz: -Math.cos(ship.angle) * distance + windDz,
      windDx, windDz,
    }
  })

  let remaining = 1
  let stationaryContacts = 0
  const maxContacts = Math.max(128, moving.length * 16)
  for (let iteration = 0; iteration < maxContacts && remaining > EPSILON; iteration++) {
    let earliest: Contact | undefined
    function consider(contact: Contact): void {
      if (!earliest || contact.time < earliest.time) earliest = contact
    }
    for (let i = 0; i < moving.length; i++) {
      const first = moving[i]!
      const firstBox = shipBox(first.ship)
      for (let j = i + 1; j < moving.length; j++) {
        const second = moving[j]!
        if (sameFleet(first.ship, second.ship)) continue
        const hit = sweep(firstBox, shipBox(second.ship),
          (first.dx - second.dx) * remaining, (first.dz - second.dz) * remaining)
        if (hit) consider({ ...hit, first, second })
      }
      for (const chest of obstacles) {
        const hit = sweep(firstBox, chestBox(chest), first.dx * remaining, first.dz * remaining)
        if (hit) consider({ ...hit, first })
      }
      const movingRadius = (Math.hypot(0.85, 2.1) + 0.5) * first.ship.scale
      for (const circle of circles) {
        const hit = movingCircleCollision(
          first.ship, first.dx * remaining, first.dz * remaining, circle, movingRadius,
        )
        if (hit) consider({ ...hit, first })
      }
      const limit = worldHalfSize - 2 * first.ship.scale
      for (const [position, velocity, axis] of [
        [first.ship.x, first.dx * remaining, { x: 1, z: 0 }],
        [first.ship.z, first.dz * remaining, { x: 0, z: 1 }],
      ] as const) {
        if (Math.abs(velocity) <= EPSILON) continue
        const sign = Math.sign(velocity)
        const time = (sign * limit - position) / velocity
        if (time >= -EPSILON && time <= 1) {
          consider({ time: Math.max(0, time), normal: { x: axis.x * sign, z: axis.z * sign }, first })
        }
      }
    }
    const fraction = earliest?.time ?? 1
    for (const item of moving) {
      item.ship.x += item.dx * remaining * fraction
      item.ship.z += item.dz * remaining * fraction
      clampShipPosition(item.ship, worldHalfSize)
    }
    remaining *= 1 - fraction
    if (!earliest) break
    resolveContact(earliest)
    stationaryContacts = fraction <= EPSILON ? stationaryContacts + 1 : 0
    if (stationaryContacts >= 16) {
      // Stop a jammed pair instead of oscillating between simultaneous contacts.
      earliest.first.dx = earliest.first.dz = 0
      if (earliest.second) earliest.second.dx = earliest.second.dz = 0
      stationaryContacts = 0
    }
  }
  if (remaining > EPSILON) console.error('Unable to resolve all ship collisions in one tick')
  if (delta > 0) {
    for (const item of moving) {
      if (item.command) {
        const forwardSpeed = (
          -Math.sin(item.ship.angle) * (item.dx - item.windDx) -
          Math.cos(item.ship.angle) * (item.dz - item.windDz)
        ) / delta
        const commandedSpeed = item.command.speed
        item.command.speed = commandedSpeed === 0 || forwardSpeed * commandedSpeed <= 0
          ? 0
          : Math.sign(commandedSpeed) * Math.min(Math.abs(commandedSpeed), Math.abs(forwardSpeed))
      }
    }
  }
}
