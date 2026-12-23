import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Received {
  method: string
  /** Decoded, to compare. */
  url: string
  query: URLSearchParams
  headers: http.IncomingHttpHeaders
  body: string
  json: any
}

type Reply = { status?: number; headers?: Record<string, string>; body: unknown } | ((req: Received, res: http.ServerResponse) => void)

/** A service on this machine: the first rule whose method and text (in the address or the body) match answers. */
export class FakeService {
  readonly received: Received[] = []
  url = ''
  private rules: { method: string | null; text: string; reply: Reply }[] = []
  private server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => this.answer(req, Buffer.concat(chunks).toString(), res))
  })

  static async start(): Promise<FakeService> {
    const service = new FakeService()
    await new Promise<void>((ready) => service.server.listen(0, '127.0.0.1', ready))
    service.url = `http://127.0.0.1:${(service.server.address() as AddressInfo).port}`
    return service
  }

  /** `on('POST /comment', …)` or `on('/comment', …)`. */
  on(rule: string, body: unknown, status = 200): this {
    return this.reply(rule, { status, body })
  }

  reply(rule: string, reply: Reply): this {
    const [, method, text] = /^(?:(GET|POST|PUT|PATCH) )?(.*)$/s.exec(rule)!
    this.rules.push({ method: method ?? null, text: text!, reply })
    return this
  }

  stop(): void {
    this.server.closeAllConnections()
    this.server.close()
  }

  private answer(req: http.IncomingMessage, body: string, res: http.ServerResponse): void {
    const url = decodeURIComponent((req.url ?? '').replaceAll('+', ' '))
    const received: Received = { method: req.method ?? '', url, query: new URL(req.url ?? '', 'http://x').searchParams, headers: req.headers, body, json: parse(body) }
    this.received.push(received)
    const rule = this.rules.find((r) => (!r.method || r.method === req.method) && (url.includes(r.text) || body.includes(r.text)))
    if (!rule) return void res.writeHead(500).end(JSON.stringify({ message: `no answer for ${req.method} ${url}` }))
    if (typeof rule.reply === 'function') return rule.reply(received, res)
    const { status = 200, headers = {}, body: answer } = rule.reply
    res.writeHead(status, headers).end(typeof answer === 'string' ? answer : JSON.stringify(answer))
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
