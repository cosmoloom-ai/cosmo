import http from 'node:http'
import https from 'node:https'
import type { FoundServer } from '../../shared/browser'
import type { WorkspacePort } from '../ports'
import { mapLimit } from '../util/async'

/** Which of the ports a task's programs listen on is the page to look at. */

/** Ports frameworks serve a page on when nobody says otherwise. */
const USUAL = [5173, 3000, 3001, 5174, 4200, 8080, 8000, 4321, 4173, 8081, 5000, 1313, 6006]
/** Programs that listen, but never with a page. */
const NEVER = /postgres|mysqld|mariadbd|redis|mongod|memcached|rabbitmq|epmd|beam\.smp|ssh|clickhouse/i
const ANSWER_MS = 1500
/** The title is in the first part of a page. */
const HEAD = 65_536

/** Asks what these ports serve; pages first, then by how usual the port is. */
export async function serversAt(ports: readonly WorkspacePort[]): Promise<FoundServer[]> {
  const byPort = new Map(ports.filter(({ process }) => !NEVER.test(process)).map((port) => [port.port, port]))
  const found = await mapLimit([...byPort.values()].slice(0, 24), 8, ask)
  const usual = ({ port }: FoundServer): number => (USUAL.includes(port) ? USUAL.indexOf(port) : USUAL.length)
  return found.filter((server) => server !== null).sort((a, b) => Number(b.page) - Number(a.page) || usual(a) - usual(b) || a.port - b.port)
}

async function ask({ port, process }: WorkspacePort): Promise<FoundServer | null> {
  for (const [scheme, client] of [['http', http], ['https', https]] as const) {
    const url = `${scheme}://localhost:${port}/`
    const answer = await get(client, url)
    if (answer) return { url, port, process, ...answer }
  }
  return null
}

/** What answers there; null: nothing that speaks HTTP. */
const get = (client: typeof http | typeof https, url: string): Promise<Pick<FoundServer, 'title' | 'page'> | null> => new Promise((resolve) => {
  // The certificate of a server on this computer is its own: only its title is read here.
  const request = client.get(url, { headers: { accept: 'text/html' }, rejectUnauthorized: false, timeout: ANSWER_MS, signal: AbortSignal.timeout(ANSWER_MS * 2) }, (response) => {
    const page = /text\/html/.test(response.headers['content-type'] ?? '') || (response.statusCode! >= 300 && response.statusCode! < 400)
    let text = ''
    const done = (): void => {
      resolve({ page, title: titleOf(text) })
      response.destroy()
    }
    response.setEncoding('utf8').on('data', (part: string) => {
      text += part
      if (!page || text.length > HEAD || text.includes('</title>')) done()
    }).on('end', done).on('error', done)
  })
  request.on('timeout', () => request.destroy()).on('error', () => resolve(null))
})

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
export const titleOf = (html: string): string =>
  (/<title[^>]*>([^<]*)/i.exec(html)?.[1] ?? '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name]!).replace(/\s+/g, ' ').trim().slice(0, 120)
