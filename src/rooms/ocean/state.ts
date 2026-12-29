import { schema, t } from '@colyseus/schema'

export const Player = schema({
  name: t.string(),
  shipClass: t.string(),
  fleetId: t.string(),
  minionLevel: t.uint8(),
  x: t.number(),
  z: t.number(),
  angle: t.number(),
  gold: t.number(),
  diamonds: t.uint32(),
  health: t.number(),
  burning: t.boolean(),
  frozen: t.boolean(),
  maxHealth: t.number(),
  stage: t.number(),
  scale: t.number(),
  weaponId: t.string(),
})

export const GoldCoin = schema({
  x: t.number(),
  z: t.number(),
})

export const Diamond = schema({
  x: t.number(),
  z: t.number(),
})

export const RumBottle = schema({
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

export const Iceberg = schema({
  x: t.number(),
  z: t.number(),
  radius: t.float32(),
  ttlSeconds: t.float32(),
})

export const IslandPoint = schema({
  x: t.float64(),
  z: t.float64(),
})

export const Island = schema({
  x: t.float64(),
  z: t.float64(),
  radius: t.float64(),
  points: t.array(IslandPoint),
})

export const FleetSettings = schema({
  basicMinionPriceGold: t.number(),
  minionUpgradePriceDiamonds: t.number(),
  requiredGold: t.number(),
  maxMinions: t.uint8(),
  maxMinionLevel: t.uint8(),
})

export const ShipClassSettings = schema({
  basicMinionPriceGold: t.number(),
  minionUpgradePriceDiamonds: t.number(),
  requiredGold: t.number(),
  maxMinions: t.uint8(),
  maxMinionLevel: t.uint8(),
})

export const Hurricane = schema({
  x: t.number(),
  z: t.number(),
  eyeRadius: t.number(),
  wallRadius: t.number(),
  outerRadius: t.number(),
  phase: t.float64(),
  angularVelocity: t.float64(),
  category: t.uint8(),
})

export const Weather = schema({
  zoneSize: t.number(),
  previousSeed: t.uint32(),
  seed: t.uint32(),
  progress: t.float64(),
  windDirection: t.string(),
  windSpeedMS: t.float32(),
  weights: t.map('float64'),
  hurricanes: t.map(Hurricane),
})

export const OceanState = schema({
  worldSize: t.number(),
  mapSeed: t.uint32(),
  fleetSettings: t.ref(FleetSettings),
  shipClassSettings: t.map(ShipClassSettings),
  weather: t.ref(Weather),
  islands: t.map(Island),
  players: t.map(Player).view(),
  coins: t.map(GoldCoin).view(),
  diamonds: t.map(Diamond).view(),
  rumBottles: t.map(RumBottle).view(),
  chests: t.map(Chest).view(),
  projectiles: t.map(Projectile).view(),
  icebergs: t.map(Iceberg).view(),
  worldCornerRadiusPercent: t.number(),
})
