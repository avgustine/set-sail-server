export function getServerConfig(env: NodeJS.ProcessEnv = process.env) {
  const rawPort = env.PORT ?? '2567'
  if (!/^\d+$/.test(rawPort)) {
    throw new RangeError('PORT must be an integer between 0 and 65535')
  }
  const port = Number(rawPort)
  if (!Number.isSafeInteger(port) || port > 65_535) {
    throw new RangeError('PORT must be an integer between 0 and 65535')
  }
  const host = (env.HOST ?? '127.0.0.1').trim()
  if (!host) throw new Error('HOST must not be empty')
  return { host, port }
}
