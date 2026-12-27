import { getServerConfig } from './config.ts'
import { loadGameConfig } from './game-config.ts'
import { createGameServer, listenGameServer } from './server.ts'

const { host, port } = getServerConfig()
const gameConfig = loadGameConfig()
const debug = process.env.SET_SAIL_DEBUG === '1' && process.env.NODE_ENV !== 'production'
const server = createGameServer(gameConfig, debug)
await listenGameServer(server, port, host)
const address = server.transport.server?.address()
if (!address || typeof address === 'string') {
  throw new Error('Unable to determine the listening address')
}
const urlHost = host.includes(':') ? `[${host}]` : host
console.log(`Set Sail server listening at http://${urlHost}:${address.port}`)
