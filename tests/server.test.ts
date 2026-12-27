import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
import test from 'node:test'
import { createGameServer, listenGameServer } from '../src/server.ts'

test('server starts and reports its health over HTTP', async (t) => {
  const server = createGameServer()
  t.after(() => server.gracefullyShutdown(false))
  await listenGameServer(server, 0, '127.0.0.1')
  const address = server.transport.server?.address()
  assert.ok(address && typeof address !== 'string')
  const response = await fetch(`http://127.0.0.1:${address.port}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: 'ok' })
})

test('server exits with an error when the port is occupied', async (t) => {
  const listener = createServer()
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve, reject) => {
    listener.close((error) => error ? reject(error) : resolve())
  }))
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')

  const result = await new Promise<{ code: number | string | null, stderr: string }>((resolve, reject) => {
    execFile(process.execPath, ['src/index.ts'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(address.port) },
      timeout: 5000,
    }, (error, _stdout, stderr) => {
      if (!error) {
        return resolve({ code: 0, stderr })
      }
      if (error.killed) {
        return reject(new Error('Server did not exit after the listen error'))
      }
      resolve({ code: error.code ?? null, stderr })
    })
  })

  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /EADDRINUSE/)
})
