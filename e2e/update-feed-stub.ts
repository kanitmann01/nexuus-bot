// Shared fixtures for the updater E2Es: the self-signed HTTPS stub feed and the
// sha512 helper. The certificate is accepted only because the tests launch the
// app with --ignore-certificate-errors; nothing in the product is changed.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const haveOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

export const sha512 = (data: Buffer): string => createHash('sha512').update(data).digest('base64')

const certificate = (directory: string): { key: Buffer; cert: Buffer } => {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      join(directory, 'key.pem'),
      '-out',
      join(directory, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  )
  return {
    key: readFileSync(join(directory, 'key.pem')),
    cert: readFileSync(join(directory, 'cert.pem')),
  }
}

export interface HttpsStub {
  readonly url: string
  /** Every path the app asked for, in order (query string stripped). */
  readonly requests: readonly string[]
  close(): Promise<void>
}

/**
 * Serves `handle(path)` over a self-signed HTTPS server on a random loopback
 * port, and removes the certificate directory on close. An undefined body is a
 * 404.
 */
export const startHttpsStub = async (
  handle: (path: string) => Buffer | undefined,
): Promise<HttpsStub> => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-cert-'))
  const { key, cert } = certificate(directory)
  const requests: string[] = []
  const server: Server = createServer({ key, cert }, (request, response) => {
    const path = (request.url ?? '/').split('?')[0] ?? '/'
    requests.push(path)
    const body = handle(path)
    if (!body) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-length': body.length }).end(body)
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  const port = (server.address() as { port: number }).port
  return {
    url: `https://127.0.0.1:${port}/`,
    requests,
    close: () =>
      new Promise<void>((closed) => {
        server.close(() => {
          rmSync(directory, { recursive: true, force: true })
          closed()
        })
      }),
  }
}
