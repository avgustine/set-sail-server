export interface BurningPlayer {
  health: number
  burning: boolean
}

interface Burn {
  endsAt: number
  nextDamageAt: number
}

const BURN_DURATION_MS = 5000
const DAMAGE_INTERVAL_MS = 1000
const DAMAGE_PER_TICK = 5

export function createFireSystem(
  players: { get(id: string): BurningPlayer | undefined },
  onDamage: (id: string, remainingHealth: number) => void,
) {
  const burns = new Map<string, Burn>()

  function ignite(id: string, now: number): void {
    const player = players.get(id)
    if (!player || player.health <= 0) throw new Error(`Cannot ignite missing or destroyed player: ${id}`)
    const current = burns.get(id)
    if (current && current.endsAt >= now) {
      current.endsAt += BURN_DURATION_MS
    } else {
      burns.set(id, { endsAt: now + BURN_DURATION_MS, nextDamageAt: now + DAMAGE_INTERVAL_MS })
    }
    player.burning = true
  }

  function update(now: number): void {
    for (const [id, burn] of burns) {
      const player = players.get(id)
      if (!player) {
        burns.delete(id)
        continue
      }
      while (burn.nextDamageAt <= now && burn.nextDamageAt <= burn.endsAt) {
        burn.nextDamageAt += DAMAGE_INTERVAL_MS
        player.health = Math.max(0, player.health - DAMAGE_PER_TICK)
        onDamage(id, player.health)
        if (player.health === 0 || !burns.has(id)) break
      }
      if (player.health === 0 || now >= burn.endsAt) {
        player.burning = false
        burns.delete(id)
      }
    }
  }

  function removePlayer(id: string): void {
    burns.delete(id)
  }

  return { ignite, update, removePlayer }
}
