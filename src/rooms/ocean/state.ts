import { schema, t } from '@colyseus/schema'

export const Player = schema({
  name: t.string(),
  x: t.number(),
  z: t.number(),
  angle: t.number(),
  gold: t.number(),
  health: t.number(),
  maxHealth: t.number(),
  stage: t.number(),
  scale: t.number(),
  weaponId: t.string(),
})

export const GoldCoin = schema({
  x: t.number(),
  z: t.number(),
})

export const Chest = schema({
  x: t.number(),
  z: t.number(),
  hits: t.number(),
})

export const Projectile = schema({
  ownerId: t.string(),
  weaponId: t.string(),
  x: t.number(),
  z: t.number(),
  angle: t.number(),
})

export const Weather = schema({
  zoneSize: t.number(),
  previousSeed: t.uint32(),
  seed: t.uint32(),
  progress: t.float64(),
  weights: t.map('float64'),
})

export const OceanState = schema({
  worldSize: t.number(),
  weather: t.ref(Weather),
  players: t.map(Player),
  coins: t.map(GoldCoin),
  chests: t.map(Chest),
  projectiles: t.map(Projectile),
})
