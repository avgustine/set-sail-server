import type { Point } from '../ship/collision/geometry.ts'
import { pointInPolygon } from '../ship/collision/polygon.ts'

export interface IslandOutline extends Point {
  points: readonly Point[]
}

export interface IslandBounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export function islandBounds(points: readonly Point[]): IslandBounds {
  return points.reduce((bounds, point) => ({
    minX: Math.min(bounds.minX, point.x), maxX: Math.max(bounds.maxX, point.x),
    minZ: Math.min(bounds.minZ, point.z), maxZ: Math.max(bounds.maxZ, point.z),
  }), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity })
}

function pointSegmentDistanceSquared(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x
  const dz = end.z - start.z
  const lengthSquared = dx * dx + dz * dz
  const fraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
    ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared,
  ))
  return (point.x - start.x - fraction * dx) ** 2 + (point.z - start.z - fraction * dz) ** 2
}

function cross(first: Point, second: Point, third: Point): number {
  return (second.x - first.x) * (third.z - first.z) - (second.z - first.z) * (third.x - first.x)
}

function edgesTooClose(first: Point, second: Point, third: Point, fourth: Point, gapSquared: number): boolean {
  const firstSide = cross(first, second, third)
  const secondSide = cross(first, second, fourth)
  const thirdSide = cross(third, fourth, first)
  const fourthSide = cross(third, fourth, second)
  if (((firstSide < 0 && secondSide > 0) || (firstSide > 0 && secondSide < 0)) &&
      ((thirdSide < 0 && fourthSide > 0) || (thirdSide > 0 && fourthSide < 0))) return true
  return pointSegmentDistanceSquared(first, third, fourth) < gapSquared ||
    pointSegmentDistanceSquared(second, third, fourth) < gapSquared ||
    pointSegmentDistanceSquared(third, first, second) < gapSquared ||
    pointSegmentDistanceSquared(fourth, first, second) < gapSquared
}

export function islandsTooClose(first: IslandOutline, second: IslandOutline, gap: number): boolean {
  const firstBounds = islandBounds(first.points)
  const secondBounds = islandBounds(second.points)
  if (first.x + firstBounds.maxX + gap <= second.x + secondBounds.minX ||
      second.x + secondBounds.maxX + gap <= first.x + firstBounds.minX ||
      first.z + firstBounds.maxZ + gap <= second.z + secondBounds.minZ ||
      second.z + secondBounds.maxZ + gap <= first.z + firstBounds.minZ) return false

  const offset = { x: second.x - first.x, z: second.z - first.z }
  const firstPoint = first.points[0]!
  const secondPoint = second.points[0]!
  if (pointInPolygon({ x: firstPoint.x - offset.x, z: firstPoint.z - offset.z }, second.points) ||
      pointInPolygon({ x: secondPoint.x + offset.x, z: secondPoint.z + offset.z }, first.points)) return true
  for (let firstIndex = 0; firstIndex < first.points.length; firstIndex++) {
    const firstStart = first.points[firstIndex]!
    const firstEnd = first.points[(firstIndex + 1) % first.points.length]!
    for (let secondIndex = 0; secondIndex < second.points.length; secondIndex++) {
      const localStart = second.points[secondIndex]!
      const localEnd = second.points[(secondIndex + 1) % second.points.length]!
      const secondStart = { x: localStart.x + offset.x, z: localStart.z + offset.z }
      const secondEnd = { x: localEnd.x + offset.x, z: localEnd.z + offset.z }
      if (edgesTooClose(firstStart, firstEnd, secondStart, secondEnd, gap * gap)) return true
    }
  }
  return false
}