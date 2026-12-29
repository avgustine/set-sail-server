export interface NearbyClient {
  sessionId: string
  send(type: string, message: unknown, options?: { afterNextPatch?: boolean }): unknown
}

export interface NearbyPlayer {
  x: number
  z: number
}

export interface NearbyPosition {
  x: number
  z: number
}

const INTEREST_LEAVE_RADIUS = 140

export function broadcastNearbyAtPositions<T>(
  clients: Iterable<NearbyClient>,
  players: ReadonlyMap<string, NearbyPlayer>,
  type: string,
  message: T,
  positions: readonly NearbyPosition[],
  includedIds: readonly string[] = [],
  afterNextPatch = false,
): void {
  const included = new Set(includedIds)
  for (const client of clients) {
    const player = players.get(client.sessionId)
    if (!player) continue
    const nearby = positions.some(({ x, z }) => {
      const dx = player.x - x
      const dz = player.z - z
      return dx * dx + dz * dz <= INTEREST_LEAVE_RADIUS ** 2
    })
    if (included.has(client.sessionId) || nearby) {
      client.send(type, message, { afterNextPatch })
    }
  }
}

export function broadcastNearby<T>(
  clients: Iterable<NearbyClient>,
  players: ReadonlyMap<string, NearbyPlayer>,
  type: string,
  message: T,
  x: number,
  z: number,
  includedIds: readonly string[] = [],
): void {
  broadcastNearbyAtPositions(clients, players, type, message, [{ x, z }], includedIds)
}
