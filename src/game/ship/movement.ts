import { clampPointToRoundedWorld } from '../world-boundary.ts'

export interface MovementInput {
  forward: number
  turn: number
  aimAngle?: number
}

export interface WindVelocity {
  x: number
  z: number
}

export interface MotionCommand {
  movement: MovementInput
  speed: number
  turnSpeed: number
  windVelocity?: WindVelocity
}

const WIND_SPEED_SCALE = 0.2
const WIND_VECTORS: Readonly<Record<string, WindVelocity>> = {
  n: { x: 0, z: -1 },
  ne: { x: Math.SQRT1_2, z: -Math.SQRT1_2 },
  e: { x: 1, z: 0 },
  se: { x: Math.SQRT1_2, z: Math.SQRT1_2 },
  s: { x: 0, z: 1 },
  sw: { x: -Math.SQRT1_2, z: Math.SQRT1_2 },
  w: { x: -1, z: 0 },
  nw: { x: -Math.SQRT1_2, z: -Math.SQRT1_2 },
}

export function getWindVelocity(direction: string, speedMS: number, response: number): WindVelocity {
  if (!Number.isFinite(speedMS) || speedMS < 0) throw new RangeError('Wind speed must be non-negative and finite')
  if (!Number.isFinite(response) || response < 0) throw new RangeError('Wind response must be non-negative and finite')
  if (direction === 'calm') return { x: 0, z: 0 }
  const vector = WIND_VECTORS[direction]
  if (!vector) throw new RangeError(`Unknown wind direction: ${direction}`)
  const scale = speedMS * response * WIND_SPEED_SCALE
  return { x: vector.x * scale, z: vector.z * scale }
}

export function updateSpeed(
  speed: number, forward: number, maxSpeed: number, acceleration: number, deceleration: number, delta: number,
): number {
  const target = forward * maxSpeed
  const reversing = speed * target < 0
  const desired = reversing ? 0 : target
  const rate = Math.abs(desired) > Math.abs(speed) ? acceleration : deceleration
  const change = Math.min(Math.abs(desired - speed), rate * delta)
  return speed + Math.sign(desired - speed) * change
}

export function targetHeading(angle: number, input: MovementInput, turnSpeed: number, delta: number): number {
  const difference = input.aimAngle === undefined
    ? input.turn * turnSpeed * delta
    : Math.atan2(Math.sin(input.aimAngle - angle), Math.cos(input.aimAngle - angle))
  const limit = turnSpeed * delta
  const next = angle + Math.max(-limit, Math.min(limit, difference))
  return Math.atan2(Math.sin(next), Math.cos(next))
}

interface ShipPosition {
  x: number
  z: number
  angle: number
  scale: number
}

export function clampShipPosition(ship: Pick<ShipPosition, 'x' | 'z' | 'scale'>, worldHalfSize: number, cornerRadiusPercent = 20): void {
  const position = clampPointToRoundedWorld(ship.x, ship.z, worldHalfSize, cornerRadiusPercent)
  ship.x = position.x
  ship.z = position.z
}

export function readMovement(value: unknown): MovementInput | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  if (!('forward' in value) || !('turn' in value)) return undefined
  const { forward, turn } = value
  const aimAngle = 'aimAngle' in value ? value.aimAngle : undefined
  if (
    (forward !== -1 && forward !== 0 && forward !== 1) ||
    (turn !== -1 && turn !== 0 && turn !== 1) ||
    (aimAngle !== undefined && (typeof aimAngle !== 'number' ||
      !Number.isFinite(aimAngle) || Math.abs(aimAngle) > Math.PI))
  ) return undefined
  return aimAngle === undefined ? { forward, turn } : { forward, turn, aimAngle }
}
