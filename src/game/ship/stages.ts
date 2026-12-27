const stages = [
  { index: 0, minGold: 0, scale: 1, maxHealth: 100, projectileCount: 1 },
  { index: 1, minGold: 25, scale: 1.3, maxHealth: 200, projectileCount: 2 },
  { index: 2, minGold: 50, scale: 1.6, maxHealth: 300, projectileCount: 3 },
] as const

export function getShipStage(gold: number) {
  if (!Number.isSafeInteger(gold) || gold < 0) throw new RangeError('Gold must be a non-negative safe integer')
  const stage = stages.findLast((candidate) => gold >= candidate.minGold)
  if (!stage) throw new Error('No ship stage for gold')
  return stage
}
