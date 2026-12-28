import { sign } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { inject, onTestFinished } from 'vitest'

/** Whether the app under test takes releases of the tests: a packaged one knows only Cosmo's own key. */
export const TAKES_RELEASES = !process.env.COSMO_PACKAGED

/** A server with one release until the test ends. `manifest` is asked each time for a status and its text; the signature is of the text given last. */
export async function serveRelease(manifest: () => [status: number, text: string]): Promise<void> {
  let given = ''
  const server = http.createServer((request, reply) => {
    if (request.url === '/latest/download/latest.json') {
      const [status, text] = manifest()
      given = text
      reply.writeHead(status).end(text)
    } else if (request.url === '/latest/download/latest.json.sig') reply.end(`${sign(null, Buffer.from(given), inject('releaseKey')).toString('hex')}\n`)
    else reply.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  process.env.COSMO_RELEASES_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  onTestFinished(() => {
    delete process.env.COSMO_RELEASES_URL
    server.close()
  })
}
