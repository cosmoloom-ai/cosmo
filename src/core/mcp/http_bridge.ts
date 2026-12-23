import http from 'node:http'
import https from 'node:https'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { reason } from '../util/paths'

/**
 * A URL server as a program: messages come in as lines and go to the server by HTTP, with its saved headers, and what it says comes
 * out as lines (the MCP's "Streamable HTTP" on one side, "stdio" on the other). For agents that take no servers by URL, or would
 * want the saved values in a file.
 */

interface Message {
  id?: string | number
  method?: string
  result?: { protocolVersion?: string }
}

export interface Bridged {
  url: string
  headers: Record<string, string>
}

/** How far a stream was read, to go on there when it breaks off. */
interface Place {
  /** The last event with a name; null: it cannot be asked for again. */
  id: string | null
  /** How long the server wants to be left alone before that. */
  wait: number
}

const TAKES = 'application/json, text/event-stream'
/** What a program answers when the server behind it cannot be asked. */
const UNREACHABLE = -32000
const CONNECT_MS = 20_000
/** What is under way when the agent is done may still end. */
const GRACE_MS = 1000
const WAIT_MS = 1000
const LONGEST_WAIT_MS = 60_000
/** So often an answer is asked for again without hearing anything new. */
const TRIES = 20

/** Ends when `input` does. */
export async function bridge({ url, headers }: Bridged, input: Readable, output: Writable): Promise<void> {
  /** The conversation, as the server names it once it begins. */
  const talk: Record<string, string> = {}
  const over = new AbortController()
  const { signal } = over
  const say = (message: unknown): void => void output.write(`${JSON.stringify(message)}\n`)
  /** The agent's first message; a server that was started again wants to hear it once more. */
  let hello: string | null = null
  let renewing: Promise<void> | null = null
  let isListening = false

  const ask = async (method: string, body?: string, more = {}): Promise<http.IncomingMessage> => {
    const given = { accept: TAKES, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers, ...talk, ...more }
    const answer = await requested(new URL(url), method, given, body, signal)
    const next = answer.headers.location
    if (![307, 308].includes(answer.statusCode!) || next === undefined) return answer
    answer.resume()
    // The saved headers are for this server and nobody else.
    const to = new URL(next, url)
    if (to.origin !== new URL(url).origin) throw new Error(`it sends on to ${to.origin}, which does not get its saved headers`)
    return requested(to, method, given, body, signal)
  }

  /** A server that was started again does not know the conversation: it begins anew, and the agent need not know. */
  const post = async (line: string, message: Message): Promise<http.IncomingMessage> => {
    await renewing
    const session = talk['mcp-session-id']
    const answer = await ask('POST', line)
    if (answer.statusCode !== 404 || session === undefined || hello === null || message.method === 'initialize') return checked(answer)
    answer.resume()
    // Another message can have found out before.
    if (talk['mcp-session-id'] === session) renewing ??= begin(hello).finally(() => (renewing = null))
    await renewing
    return checked(await ask('POST', line))
  }

  const begin = async (line: string): Promise<void> => {
    delete talk['mcp-session-id']
    const answer = checked(await ask('POST', line))
    meet(answer)
    for await (const said of messages(answer, { id: null, wait: 0 })) if (greeted(said)) break
    checked(await ask('POST', '{"jsonrpc":"2.0","method":"notifications/initialized"}')).resume()
    void listen()
  }
  const meet = (answer: http.IncomingMessage): void => {
    const session = answer.headers['mcp-session-id']
    if (typeof session === 'string') talk['mcp-session-id'] = session
  }
  const greeted = ({ result }: Message): boolean => {
    if (result?.protocolVersion) talk['mcp-protocol-version'] = result.protocolVersion
    return result !== undefined
  }

  /** Says everything the server answers to `message`; `settled` once nothing has to wait for it any more. */
  const send = async (line: string, message: Message, settled: () => void): Promise<void> => {
    const { id, method } = message
    const isRequest = id !== undefined && method !== undefined
    let isAnswered = false
    try {
      let answer = await post(line, message)
      if (method === 'initialize') meet(answer)
      if (!isRequest) settled()
      const place: Place = { id: null, wait: WAIT_MS }
      for (let tries = TRIES; ; tries--) {
        const from = place.id
        for await (const said of messages(answer, place)) {
          if (method === 'initialize') greeted(said)
          say(said)
          if (said.id !== id || said.method !== undefined) continue
          isAnswered = true
          settled()
        }
        if (place.id !== from) tries = TRIES
        // It may let go of a long call, and be asked for the rest later.
        if (!isRequest || isAnswered || place.id === null || tries === 0) break
        await sleep(place.wait, null, { signal })
        answer = checked(await ask('GET', undefined, { 'last-event-id': place.id }))
      }
      if (isRequest && !isAnswered) throw new Error('it gave no answer')
    } catch (e) {
      if (isRequest && !isAnswered && !signal.aborted) say({ jsonrpc: '2.0', id, error: { code: UNREACHABLE, message: `${url}: ${reason(e)}` } })
    } finally {
      settled()
    }
  }

  /** What the server says by itself, for as long as the conversation goes on; many have no such line. */
  const listen = async (): Promise<void> => {
    if (isListening) return
    isListening = true
    let place: Place = { id: null, wait: WAIT_MS }
    let session = talk['mcp-session-id']
    let quiet = 1
    while (!signal.aborted) {
      if (session !== talk['mcp-session-id']) [session, place] = [talk['mcp-session-id'], { id: null, wait: WAIT_MS }]
      const answer = await ask('GET', undefined, place.id === null ? {} : { 'last-event-id': place.id }).catch(() => null)
      if (answer && !(answer.statusCode === 200 && isStream(answer))) {
        answer.resume()
        break
      }
      try {
        for await (const said of answer ? messages(answer, place) : []) {
          say(said)
          quiet = 1
        }
      } catch {
        // It broke off, and is asked for again.
      }
      await sleep(Math.min(place.wait * quiet, LONGEST_WAIT_MS), null, { signal }).catch(() => {})
      quiet *= 2
    }
    isListening = false
  }

  for (const end of ['end', 'close']) input.once(end, () => void sleep(GRACE_MS, null, { signal, ref: false }).then(() => over.abort(), () => {}))
  const underWay = new Set<Promise<void>>()
  for await (const line of createInterface({ input })) {
    if (!line.trim()) continue
    const message = JSON.parse(line) as Message
    if (message.method === 'initialize') hello = line
    const { promise: isSettled, resolve } = Promise.withResolvers<void>()
    const sent = send(line, message, resolve).finally(() => underWay.delete(sent))
    underWay.add(sent)
    // The conversation has to stand before anything else is said, and what is only told keeps its place.
    if (message.method === 'initialize' || message.id === undefined || message.method === undefined) await isSettled
    if (message.method === 'notifications/initialized') void listen()
  }
  await Promise.all(underWay)
  over.abort()
  if (talk['mcp-session-id'] !== undefined) await requested(new URL(url), 'DELETE', { ...headers, ...talk }, undefined, AbortSignal.timeout(2000)).then((answer) => answer.resume(), () => {})
}

/** Not with `fetch`, which gives up after five minutes without a word: a tool may take longer. A server that is gone is still noticed. */
function requested(to: URL, method: string, headers: http.OutgoingHttpHeaders, body: string | undefined, signal: AbortSignal): Promise<http.IncomingMessage> {
  return new Promise((done, fail) => {
    const isSecure = to.protocol === 'https:'
    // A connection of its own: one kept from the last call could just be closing.
    const asked = (isSecure ? https : http).request(to, { method, headers, signal, agent: false })
    const late = setTimeout(() => asked.destroy(new Error(`no connection within ${CONNECT_MS / 1000} s`)), CONNECT_MS)
    asked.once('socket', (socket) => socket.setKeepAlive(true, 30_000).once(isSecure ? 'secureConnect' : 'connect', () => clearTimeout(late)))
    asked.once('response', done)
    asked.on('error', fail).once('close', () => clearTimeout(late))
    asked.end(body)
  })
}

function checked(answer: http.IncomingMessage): http.IncomingMessage {
  const { statusCode: status = 0, statusMessage = '' } = answer
  if (status >= 200 && status < 300) return answer
  answer.resume()
  throw new Error(`HTTP ${status} ${statusMessage}`.trim())
}

const isStream = (answer: http.IncomingMessage): boolean => Boolean(answer.headers['content-type']?.includes('text/event-stream'))

/** The messages of an answer, as they come. A stream that can be asked for again ends quietly when it breaks off. */
async function* messages(answer: http.IncomingMessage, place: Place): AsyncGenerator<Message> {
  if (!isStream(answer)) {
    const body = await text(answer)
    if (body.trim()) yield* [JSON.parse(body) as Message | Message[]].flat()
    return
  }
  try {
    for await (const data of events(answer, place)) yield* messagesIn(data)
  } catch (e) {
    if (place.id === null) throw e
  }
}

/** One event that cannot be read is no reason to lose those after it. */
function messagesIn(data: string): Message[] {
  try {
    return [JSON.parse(data) as Message | Message[]].flat().filter((message) => typeof message === 'object' && message !== null)
  } catch {
    return []
  }
}

/** The data of each message in a stream of events; one without data only names a place. */
async function* events(answer: http.IncomingMessage, place: Place): AsyncGenerator<string> {
  let rest = ''
  let data: string[] = []
  let type = ''
  for await (const part of answer.setEncoding('utf8') as AsyncIterable<string>) {
    const lines = (rest + part).split(/\r\n|\n|\r(?!$)/)
    rest = lines.pop()!
    for (const line of lines) {
      if (line === '') {
        const said = data.join('\n')
        if (said && (type === '' || type === 'message')) yield said
        data = []
        type = ''
        continue
      }
      const [, field, value] = /^([^:]*):? ?(.*)$/s.exec(line)!
      if (field === 'data') data.push(value!)
      else if (field === 'event') type = value!
      else if (field === 'id') place.id = value! || null
      else if (field === 'retry' && /^\d+$/.test(value!)) place.wait = Math.min(Number(value), LONGEST_WAIT_MS)
    }
  }
}
