export interface ProjectileWeapon {
  id: string
  cooldownMs: number
  speed: number
  lifetime: number
  damage: number
  radius: number
  muzzleOffset: number
}

export const CANNON: ProjectileWeapon = {
  id: 'cannon',
  cooldownMs: 300,
  speed: 24,
  lifetime: 3,
  damage: 25,
  radius: 0.3,
  muzzleOffset: 2.7,
}

const weapons = new Map<string, ProjectileWeapon>([[CANNON.id, CANNON]])

export function getWeapon(id: string): ProjectileWeapon {
  const weapon = weapons.get(id)
  if (!weapon) throw new Error(`Unknown weapon: ${id}`)
  return weapon
}
