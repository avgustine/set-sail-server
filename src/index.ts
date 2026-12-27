import { getServerConfig } from './config.ts'
import { loadGameConfig } from './game-config.ts'
import { createGameServer, listenGameServer } from './server.ts'

const { host, port } = getServerConfig()
const gameConfig = loadGameConfig()
if (gameConfig.bots.enabled) console.warn('Bot settings are placeholders: online bots are not implemented')
const server = createGameServer(gameConfig)
await listenGameServer(server, port, host)
const address = server.transport.server?.address()
if (!address || typeof address === 'string') {
  throw new Error('Unable to determine the listening address')
}
const urlHost = host.includes(':') ? `[${host}]` : host
console.log(`Set Sail server listening at http://${urlHost}:${address.port}`)
