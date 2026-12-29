import { StateView, type Schema } from '@colyseus/schema'

const INTEREST_ENTER_RADIUS = 120
const INTEREST_LEAVE_RADIUS = 140

type InterestEntity = Schema & { x: number, z: number }

export function syncInterestMap<T extends InterestEntity>(
  view: StateView,
  entities: Iterable<[string, T]>,
  x: number,
  z: number,
  alwaysVisibleId?: string,
  alwaysVisible?: (entity: T) => boolean,
): void {
  for (const [id, entity] of entities) {
    const visible = view.has(entity)
    const radius = visible ? INTEREST_LEAVE_RADIUS : INTEREST_ENTER_RADIUS
    const dx = entity.x - x
    const dz = entity.z - z
    const inRange = dx * dx + dz * dz <= radius * radius
    if (id === alwaysVisibleId || alwaysVisible?.(entity) || inRange) {
      if (!visible) view.add(entity)
    } else if (visible) {
      view.remove(entity)
    }
  }
}
