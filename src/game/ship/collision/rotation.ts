import {
  isShipPathClear, maxTurnShift, sameFleet, type CircleObstacle, type CollisionShip, type Point,
} from './geometry.ts'
import { findFreeTurnPosition } from './position.ts'

export function rotateShip(
  ship: CollisionShip, targetAngle: number, players: Iterable<CollisionShip>, chests: Iterable<Point>,
  worldHalfSize: number, circles: readonly CircleObstacle[] = [], cornerRadiusPercent = 20,
): void {
  const otherShips = [...players].filter((other) => other !== ship && !sameFleet(ship, other))
  const chestList = [...chests]
  const difference = Math.atan2(Math.sin(targetAngle - ship.angle), Math.cos(targetAngle - ship.angle))
  const steps = Math.ceil(Math.abs(difference) / 0.025)
  if (steps === 0) return
  const increment = difference / steps
  for (let step = 0; step < steps; step++) {
    const targetAngle = ship.angle + increment
    const position = findFreeTurnPosition(
      ship, targetAngle, otherShips, chestList, worldHalfSize, circles, cornerRadiusPercent,
    )
    const maxShift = maxTurnShift(ship, increment)
    if (!position || Math.hypot(position.x - ship.x, position.z - ship.z) > maxShift ||
      !isShipPathClear(ship, position, otherShips, chestList, circles, worldHalfSize, cornerRadiusPercent)) break
    ship.x = position.x
    ship.z = position.z
    ship.angle = targetAngle
  }
  ship.angle = Math.atan2(Math.sin(ship.angle), Math.cos(ship.angle))
}

export function aimShip(
  ship: CollisionShip, angle: number, players: Iterable<CollisionShip>, chests: Iterable<Point>, worldHalfSize: number,
  circles: readonly CircleObstacle[] = [], cornerRadiusPercent = 20,
): void {
  rotateShip(ship, angle, players, chests, worldHalfSize, circles, cornerRadiusPercent)
}
