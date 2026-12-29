import assert from 'node:assert/strict'
import test from 'node:test'
import { logServerEmpty, logServerPlayerJoined } from '../src/logging/game-events.ts'

test('server lifecycle logs have concise warmup and cleanup messages', (t) => {
  // Arrange
  const lines: string[] = []
  t.mock.method(console, 'info', (line: string) => { lines.push(line) })

  // Act
  logServerPlayerJoined('room-1')
  logServerEmpty('room-1')

  // Assert
  assert.equal(JSON.parse(lines[0]).event, 'server.player_joined')
  assert.equal(JSON.parse(lines[0]).message, 'We have a player, generating map and warming up')
  assert.equal(JSON.parse(lines[1]).event, 'server.empty')
  assert.equal(JSON.parse(lines[1]).message, 'server empty, cleaning up')
})
