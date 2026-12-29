const adjectives = [
  'One-Legged', 'Red', 'Black', 'Stormy', 'Silver', 'Fearless', 'Sly', 'Salty', 'Crooked', 'Daring',
] as const

const pirateNames = [
  'Willy', 'Beard', 'Jack', 'Anne', 'Flint', 'Morgan', 'Bonny', 'Rook', 'Drake', 'Nell',
] as const

export function randomMinionName(random: () => number = Math.random): string {
  const adjective = adjectives[Math.floor(random() * adjectives.length)]
  const name = pirateNames[Math.floor(random() * pirateNames.length)]
  if (!adjective || !name) throw new RangeError('Random value must be in [0, 1)')
  return `${adjective} ${name}`
}