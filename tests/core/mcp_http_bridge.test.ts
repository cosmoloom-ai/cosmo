import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { text } from 'node:stream/consumers'
import { afterEach, expect, it } from 'vitest'
import { bridge } from '../../src/core/mcp/http_bridge'
import { within } from '../limits'

interface Call {
  method: string
  headers: http.IncomingHttpHeaders
  body: any
}

const open: http.Server[] = []
afterEach(() => open.splice(0).forEach((server) => (server.closeAllConnections(), server.close())))

/** A server that answers as `answer` says; every call is kept. */
async function server(answer: (call: Call, to: http.ServerResponse, url: string) => void): Promise<{ url: string; calls: Call[] }> {
  const calls: Call[] = []
  const listening = http.createServer(async (from, to) => {
    const body = await text(from)
    const call = { method: from.method!, headers: from.headers, body: body && JSON.parse(body) }
    calls.push(call)
    answer(call, to, from.url!)
  })
  open.push(listening)
  await new Promise<void>((done) => listening.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${(listening.address() as AddressInfo).port}/mcp`, calls }
}

const json = (to: http.ServerResponse, body: unknown, headers = {}): void => void to.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))

/** Say `messages`, one after the other or without waiting for the answers, and give back all that came out. */
async function talk(url: string, messages: object[], settle = 0): Promise<any[]> {
  const [input, output] = [new PassThrough(), new PassThrough()]
  const heard = text(output)
  const over = bridge({ url, headers: { Authorization: 'Bearer s3cret' } }, input, output)
  for (const message of messages) input.write(`${JSON.stringify(message)}\n`)
  await new Promise((done) => setTimeout(done, settle || 100))
  input.end()
  await over
  output.end()
  return (await heard).split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown)
}

const HELLO = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }

it('carries a conversation: the saved headers, the session and the version go with every message', async () => {
  const { url, calls } = await server(({ method, body }, to) => {
    if (method === 'GET') return void to.writeHead(405).end()
    if (method === 'DELETE') return void to.writeHead(200).end()
    if (body.method === 'initialize') return json(to, { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }, { 'mcp-session-id': 'S1' })
    if (body.id === undefined) return void to.writeHead(202).end()
    json(to, { jsonrpc: '2.0', id: body.id, result: { tools: [] } })
  })
  expect(await talk(url, [HELLO, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'a', method: 'tools/list' }])).toEqual([
    { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }, { jsonrpc: '2.0', id: 'a', result: { tools: [] } }
  ])
  expect(calls.every(({ headers }) => headers.authorization === 'Bearer s3cret')).toBe(true)
  expect(calls[0]!.headers).not.toHaveProperty('mcp-session-id')
  for (const { headers } of calls.slice(1)) expect(headers).toMatchObject({ 'mcp-session-id': 'S1', 'mcp-protocol-version': '2025-03-26' })
  expect(calls.map(({ method }) => method).sort()).toEqual(['DELETE', 'GET', 'POST', 'POST', 'POST'])
})

it('hears a stream, whatever the pieces it comes in, and what the server says by itself', async () => {
  const { url } = await server(({ method, body }, to) => {
    if (method === 'DELETE') return void to.writeHead(200).end()
    to.writeHead(200, { 'content-type': 'text/event-stream' })
    if (method === 'GET') return void to.write('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n')
    if (body.id === undefined) return void to.end()
    const said = `: hello\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"text":"ü"}}\r\n\r\ndata: {"jsonrpc":"2.0",\ndata: "id":${body.id},"result":{}}\n\n`
    const bytes = Buffer.from(said)
    // Cut inside a letter and between the two signs of a line end.
    const [one, two] = [said.indexOf('ü') + 1, bytes.indexOf('\r\n\r\n') + 1]
    to.write(bytes.subarray(0, one))
    setTimeout(() => to.write(bytes.subarray(one, two)), 10)
    setTimeout(() => to.end(bytes.subarray(two)), 20)
  })
  const heard = await talk(url, [HELLO, { jsonrpc: '2.0', method: 'notifications/initialized' }], 200)
  expect(heard).toEqual([
    { jsonrpc: '2.0', method: 'notifications/progress', params: { text: 'ü' } }, { jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', method: 'notifications/tools/list_changed' }
  ])
})

it('a slow answer holds up no other', async () => {
  const { url } = await server(({ body }, to) => void setTimeout(() => json(to, { jsonrpc: '2.0', id: body.id, result: {} }), body.id === 2 ? 80 : 0))
  const heard = await talk(url, [HELLO, { jsonrpc: '2.0', id: 2, method: 'tools/call' }, { jsonrpc: '2.0', id: 3, method: 'tools/call' }], 200)
  expect(heard.map(({ id }) => id as number)).toEqual([1, 3, 2])
})

it('every request gets an answer: an error when the server gives none', async () => {
  const { url } = await server(({ body }, to) => void (body.id === 1 ? to.writeHead(401).end('no') : to.writeHead(202).end()))
  const heard = await talk(url, [HELLO, { jsonrpc: '2.0', id: 2, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/cancelled' }])
  expect(heard).toEqual([
    { jsonrpc: '2.0', id: 1, error: { code: -32000, message: expect.stringContaining('HTTP 401') as string } },
    { jsonrpc: '2.0', id: 2, error: { code: -32000, message: expect.stringContaining('no answer') as string } }
  ])
  expect((await talk('http://127.0.0.1:9/mcp', [HELLO]))[0]).toMatchObject({ id: 1, error: { code: -32000 } })
})

it('follows a new address on the same server, and gives the saved headers to no other', async () => {
  const moved = await server((call, to, at) => (at === '/mcp' ? void to.writeHead(307, { location: '/mcp/' }).end() : json(to, { jsonrpc: '2.0', id: call.body.id, result: {} })))
  expect(await talk(moved.url, [HELLO])).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }])
  const other = await server((_, to) => json(to, {}))
  const away = await server((_, to) => void to.writeHead(307, { location: other.url }).end())
  expect((await talk(away.url, [HELLO]))[0]).toMatchObject({ id: 1, error: { message: expect.stringContaining('does not get its saved headers') as string } })
  expect(other.calls).toEqual([])
})

const stream = (to: http.ServerResponse, headers = {}): http.ServerResponse => to.writeHead(200, { 'content-type': 'text/event-stream', ...headers })
const answered = (id: unknown): string => `data: {"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":{}}\n\n`

it('passes over events that hold no message: one that only names a place, a ping, one that cannot be read', async () => {
  const { url } = await server(({ body }, to) => void stream(to).end(`id: 1\ndata: \n\nevent: ping\ndata: {}\n\ndata: ping\n\n${answered(body.id)}`))
  expect(await talk(url, [HELLO])).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }])
})

it('goes on once it was answered, also when the server leaves the stream open, and ends with its input', async () => {
  const { url, calls } = await server(({ method, body }, to) => {
    if (method === 'GET') return void to.writeHead(405).end()
    stream(to).write(body.id === undefined ? ': nothing\n\n' : answered(body.id))
  })
  const heard = await talk(url, [HELLO, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }])
  expect(heard.map(({ id }) => id as number)).toEqual([1, 2])
  expect(calls.map(({ body }) => body?.method as string)).toContain('tools/list')
})

it('ends with its input also when the server never answers', async () => {
  const { url } = await server(() => {})
  const began = performance.now()
  expect(await talk(url, [HELLO])).toEqual([])
  expect(performance.now() - began).toBeLessThan(within(3000))
})

it('asks for the rest of an answer whose stream was let go, and listens again when that line ends', async () => {
  let listened = 0
  const { url, calls } = await server(({ method, body, headers }, to) => {
    if (method === 'GET' && headers['last-event-id'] === 'a7') return void stream(to).end(answered(2))
    if (method === 'GET') return void stream(to).end(`retry: 10\ndata: {"jsonrpc":"2.0","method":"notifications/n${++listened}"}\n\n`)
    if (body.id === undefined) return void to.writeHead(202).end()
    stream(to).end(body.id === 2 ? 'id: a7\nretry: 10\ndata: \n\n' : answered(body.id))
  })
  const heard = await talk(url, [HELLO, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/call' }], 200)
  expect(heard.filter(({ id }) => id !== undefined).map(({ id }) => id as number)).toEqual([1, 2])
  expect(heard.map(({ method }) => method as string)).toEqual(expect.arrayContaining(['notifications/n1', 'notifications/n2']))
  expect(calls.find(({ headers }) => headers['last-event-id'] === 'a7')).toBeTruthy()
})

it('begins anew with a server that was started again, and the agent hears nothing of it', async () => {
  let session = 'S1'
  const { url, calls } = await server(({ method, body, headers }, to) => {
    if (method === 'DELETE') return void to.writeHead(200).end()
    if (body?.method === 'initialize') return json(to, { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }, { 'mcp-session-id': session })
    if (headers['mcp-session-id'] !== session) return void to.writeHead(404).end()
    if (method === 'GET') return void to.writeHead(405).end()
    if (body.id === undefined) return void to.writeHead(202).end()
    json(to, { jsonrpc: '2.0', id: body.id, result: { tools: [session] } })
    session = 'S2'
  })
  const input = new PassThrough()
  const output = new PassThrough()
  const lines: any[] = []
  output.on('data', (data: Buffer) => lines.push(...data.toString().split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown)))
  const over = bridge({ url, headers: {} }, input, output)
  const say = (message: object): void => void input.write(`${JSON.stringify(message)}\n`)
  say(HELLO)
  say({ jsonrpc: '2.0', method: 'notifications/initialized' })
  say({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  await expect.poll(() => lines.length).toBe(2)
  // Both find the conversation gone; it begins once.
  say({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  say({ jsonrpc: '2.0', id: 4, method: 'tools/list' })
  await expect.poll(() => lines.length).toBe(4)
  input.end()
  await over
  expect(lines.slice(2).map(({ id, result }) => [id as number, result] as const).toSorted()).toEqual([[3, { tools: ['S2'] }], [4, { tools: ['S2'] }]])
  expect(calls.filter(({ body }) => body?.method === 'initialize')).toHaveLength(2)
})
