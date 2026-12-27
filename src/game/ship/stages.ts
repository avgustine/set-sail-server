import type { ShipStageConfig } from '../../game-config.ts'

const appearance = [
  { scale: 1, maxHealth: 100 },
  { scale: 1.3, maxHealth: 200 },
  { scale: 1.6, maxHealth: 300 },
] as const

export function getShipStage(gold: number, stages: readonly ShipStageConfig[]) {
  if (!Number.isSafeInteger(gold) || gold < 0) throw new RangeError('Gold must be a non-negative safe integer')
  const index = stages.findLastIndex((candidate) => gold >= candidate.goldRequired)
  const stage = stages[index]
  const visuals = appearance[index]
  if (!stage || !visuals) throw new Error('No ship stage for gold')
  return { index, ...visuals, ...stage }
}
