export interface WorldBoundaryOptions {
  worldHalfSize: number
  cornerRadiusPercent: number
}

export function worldCornerRadius(options: WorldBoundaryOptions): number {
  return Math.max(0, options.worldHalfSize * 2 * options.cornerRadiusPercent / 100)
}

export function isPointInsideRoundedWorld(
  x: number,
  z: number,
  worldHalfSize: number,
  cornerRadiusPercent: number,
  clearance = 0,
): boolean {
  const limit = worldHalfSize - clearance
  if (limit <= 0) return false
  const radius = worldCornerRadius({ worldHalfSize, cornerRadiusPercent })
  if (radius <= 0) return Math.abs(x) <= limit && Math.abs(z) <= limit
  const effectiveRadius = Math.max(0, radius - clearance)
  const cornerLimit = limit - effectiveRadius
  if (Math.abs(x) <= cornerLimit || Math.abs(z) <= cornerLimit) {
    return Math.abs(x) <= limit && Math.abs(z) <= limit
  }
  const dx = Math.abs(x) - cornerLimit
  const dz = Math.abs(z) - cornerLimit
  return dx * dx + dz * dz <= effectiveRadius * effectiveRadius + 1e-8
}

export function clampPointToRoundedWorld(
  x: number,
  z: number,
  worldHalfSize: number,
  cornerRadiusPercent: number,
  clearance = 0,
): { x: number, z: number } {
  const limit = worldHalfSize - clearance
  if (limit <= 0) return { x: 0, z: 0 }
  const radius = worldCornerRadius({ worldHalfSize, cornerRadiusPercent })
  if (radius <= 0) return {
    x: Math.max(-limit, Math.min(limit, x)),
    z: Math.max(-limit, Math.min(limit, z)),
  }
  const effectiveRadius = Math.max(0, radius - clearance)
  const cornerLimit = limit - effectiveRadius
  const sx = Math.sign(x) || 1
  const sz = Math.sign(z) || 1
  const ax = Math.abs(x)
  const az = Math.abs(z)
  if (ax <= limit && az <= limit && (ax <= cornerLimit || az <= cornerLimit)) {
    return { x, z }
  }
  if (ax > cornerLimit && az > cornerLimit && effectiveRadius > 0) {
    const dx = ax - cornerLimit
    const dz = az - cornerLimit
    const distance = Math.hypot(dx, dz)
    if (distance <= effectiveRadius + 1e-8) return { x, z }
    const clampedDistance = effectiveRadius
    return {
      x: sx * (cornerLimit + dx / distance * clampedDistance),
      z: sz * (cornerLimit + dz / distance * clampedDistance),
    }
  }
  return {
    x: sx * Math.min(limit, ax),
    z: sz * Math.min(limit, az),
  }
}
