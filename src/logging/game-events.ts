import type { WeatherZoneChange } from '../game/weather/weather.ts'

interface PlayerIdentity {
  sessionId: string
  name: string
}

interface PlayerConnected {
  roomId: string
  player: PlayerIdentity
  address: string | null
}

interface PlayerHit {
  roomId: string
  attacker: PlayerIdentity
  target: PlayerIdentity
  remainingHealth: number
}

interface WeatherChanged {
  roomId: string
  initial: boolean
  seed: number
  previousSeed: number | null
  zoneSize: number
  zones: Iterable<WeatherZoneChange>
}

export function logPlayerConnected(event: PlayerConnected): void {
  console.info(JSON.stringify({ timestamp: new Date().toISOString(), event: 'player.connected', ...event }))
}

export function logServerPlayerJoined(roomId: string): void {
  console.info(JSON.stringify({
    timestamp: new Date().toISOString(),
    event: 'server.player_joined',
    roomId,
    message: 'We have a player, generating map and warming up',
  }))
}

export function logServerEmpty(roomId: string): void {
  console.info(JSON.stringify({
    timestamp: new Date().toISOString(),
    event: 'server.empty',
    roomId,
    message: 'server empty, cleaning up',
  }))
}

export function logPlayerHit(event: PlayerHit): void {
  console.info(JSON.stringify({ timestamp: new Date().toISOString(), event: 'player.hit', ...event }))
}

export function logWeatherChanged({ zones, initial, ...details }: WeatherChanged): void {
  let batch: WeatherZoneChange[] = []
  let part = 1
  const write = (lastPart: boolean) => {
    console.info(JSON.stringify({
      timestamp: new Date().toISOString(),
      event: initial ? 'weather.initial' : 'weather.changed',
      ...details, part, lastPart, zones: batch,
    }))
  }
  for (const zone of zones) {
    if (batch.length === 256) {
      write(false)
      part++
      batch = []
    }
    batch.push(zone)
  }
  write(true)
}

