export interface MovementInput {
  forward: number
  turn: number
  aimAngle?: number
}

export interface MotionCommand {
  movement: MovementInput
  speed: number
  turnSpeed: number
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

export function clampShipPosition(ship: Pick<ShipPosition, 'x' | 'z' | 'scale'>, worldHalfSize: number): void {
  const limit = worldHalfSize - 2 * ship.scale
  ship.x = Math.max(-limit, Math.min(limit, ship.x))
  ship.z = Math.max(-limit, Math.min(limit, ship.z))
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
