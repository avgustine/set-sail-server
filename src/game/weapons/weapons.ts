export interface ProjectileWeapon {
  id: string
  cooldownMs: number
  speed: number
  lifetime: number
  damage: number
  radius: number
  muzzleOffset: number
  burstShots?: number
  burstIntervalMs?: number
}

export const CANNON: ProjectileWeapon = {
  id: 'cannon',
  cooldownMs: 500,
  speed: 24,
  lifetime: 3,
  damage: 25,
  radius: 0.3,
  muzzleOffset: 2.7,
}

export const MACHINE_GUN: ProjectileWeapon = {
  id: 'machine-gun',
  cooldownMs: 3000,
  speed: CANNON.speed * 1.7,
  lifetime: 3,
  damage: 5,
  radius: CANNON.radius * 0.5,
  muzzleOffset: 2.7,
  burstShots: 5,
  burstIntervalMs: 350,
}

export const MISSILE: ProjectileWeapon = {
  id: 'missile',
  cooldownMs: 3000,
  speed: CANNON.speed * 2,
  lifetime: CANNON.lifetime,
  damage: 75,
  radius: 0.4,
  muzzleOffset: 2.7,
}

export const MISSILE_COST_GOLD = 25

const weapons = new Map<string, ProjectileWeapon>([
  [CANNON.id, CANNON],
  [MACHINE_GUN.id, MACHINE_GUN],
  [MISSILE.id, MISSILE],
])

export function getWeapon(id: string): ProjectileWeapon {
  const weapon = weapons.get(id)
  if (!weapon) throw new Error(`Unknown weapon: ${id}`)
  return weapon
}
