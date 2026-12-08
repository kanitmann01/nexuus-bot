// Verifier test for #59: the packaged app's updater network session must refuse
// non-HTTPS requests (metadata, artifacts, redirects) but still attempt HTTPS.
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { _electron as electron, expect, test } from '@playwright/test'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('updater session blocks plain http and allows https attempts', async () => {
  const userDataDir = makeUserDataDir()
  let httpHits = 0
  let tcpHits = 0
  const http = createServer((_req, res) => {
    httpHits += 1
    res.end('should never be served')
  })
  const tcp = createTcpServer((socket) => {
    tcpHits += 1
    socket.destroy()
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r))
  const httpPort = (http.address() as { port: number }).port
  const tcpPort = (tcp.address() as { port: number }).port
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })
    try {
      await app.firstWindow()
      const outcome = await app.evaluate(
        async ({ session }, ports) => {
          const updaterSession = session.fromPartition('electron-updater', { cache: false })
          const attempt = async (url: string) => {
            try {
              await updaterSession.fetch(url)
              return 'ok'
            } catch (error) {
              return String(error)
            }
          }
          const control = await session
            .fromPartition('verifier-control')
            .fetch(`http://127.0.0.1:${ports.http}/control`)
            .then(() => 'ok')
            .catch((error) => String(error))
          return {
            control,
            http: await attempt(`http://127.0.0.1:${ports.http}/feed.yml`),
            httpUpper: await attempt(`HTTP://127.0.0.1:${ports.http}/feed.yml`),
            https: await attempt(`https://127.0.0.1:${ports.tcp}/feed.yml`),
          }
        },
        { http: httpPort, tcp: tcpPort },
      )
      // control: an unfiltered session can reach the plain-http server, so the block is the filter's
      expect(outcome.control).toBe('ok')
      expect(httpHits).toBe(1)
      expect(outcome.http).not.toBe('ok')
      expect(outcome.httpUpper).not.toBe('ok')
      expect(httpHits).toBe(1) // only the control request
      // https is not cancelled by the filter: the request reaches the (non-TLS) socket and fails there.
      expect(outcome.https).not.toBe('ok')
      expect(tcpHits).toBeGreaterThan(0)
    } finally {
      await app.close()
    }
  } finally {
    await new Promise<void>((r) => http.close(() => r()))
    await new Promise<void>((r) => tcp.close(() => r()))
    removeUserDataDir(userDataDir)
  }
})
