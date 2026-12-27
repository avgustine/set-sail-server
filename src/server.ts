import { createEndpoint, createRouter, defineRoom, defineServer } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'
import { loadGameConfig, type GameConfig } from './game-config.ts'
import { OceanRoom } from './rooms/ocean/ocean-room.ts'

export function createGameServer(config: GameConfig = loadGameConfig(), debug = false) {
  return defineServer({
    rooms: { ocean: defineRoom(OceanRoom, { gameConfig: config, debug }) },
    transport: new WebSocketTransport(),
    greet: false,
    routes: createRouter({
      health: createEndpoint('/health', { method: 'GET' }, async () => ({ status: 'ok' })),
    }),
  })
}

export async function listenGameServer(
  server: ReturnType<typeof createGameServer>,
  port: number,
  host: string,
) {
  const httpServer = server.transport.server
  if (!httpServer) {
    throw new Error('WebSocket transport has no HTTP server')
  }

  let onError: (error: Error) => void = () => {}
  const listenError = new Promise<never>((_, reject) => {
    onError = reject
    httpServer.once('error', onError)
  })

  try {
    await Promise.race([server.listen(port, host), listenError])
  } finally {
    httpServer.off('error', onError)
  }
}
