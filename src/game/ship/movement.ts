export interface MovementInput {
  forward: number
  turn: number
  aimAngle?: number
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

export function moveShip(ship: ShipPosition, input: MovementInput, delta: number, worldHalfSize: number, speed: number): void {
  const angle = input.aimAngle ?? ship.angle + input.turn * 2.4 * delta
  ship.angle = Math.atan2(Math.sin(angle), Math.cos(angle))
  const distance = input.forward * speed * delta
  ship.x -= Math.sin(ship.angle) * distance
  ship.z -= Math.cos(ship.angle) * distance
  clampShipPosition(ship, worldHalfSize)
}
