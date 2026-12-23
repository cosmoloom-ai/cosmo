import { clip } from '../session/types'
import { sleep } from '../util/async'
import { IntegrationError } from './errors'

/** Longest one request may take, its retries included; for a tail, the longest silence. */
const LIMIT = 20_000
const MAX_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 5
/** Waits before the second and third try, when the service does not say how long. */
const PAUSES = [300, 1000]
/** A connection the other side closed as it was used again: a new one works. */
const DROPPED = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'])
const BUSY = new Set([429, 502, 503, 504])

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH'

export interface Request {
  method?: Method
  url: string
  /** Credentials and the like: they go to the host of `url` only, never to one it redirects to. */
  headers?: Record<string, string>
  json?: unknown
  /** Asking twice changes nothing, so a failed try may be repeated. True for every GET. */
  safe?: boolean
  /** Keep only this many bytes at the end of the answer (a long log), whatever its size. */
  tail?: number
  /** Give the body of an answer with this status too: the caller reads the error in it. */
  reads?: number
}

/** The body of the answer to a request; anything but a 2xx throws an `IntegrationError`. */
export async function request(req: Request): Promise<string> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), LIMIT)
  const deadline = performance.now() + LIMIT
  const safe = req.safe ?? (req.method ?? 'GET') === 'GET'
  try {
    for (let tries = 0; ; tries++) {
      const { body, error, wait } = await attempt(req, abort.signal, timer)
      if (!error) return body
      const pause = wait ?? PAUSES[tries] ?? 0
      if (!safe || wait === null || tries >= PAUSES.length || performance.now() + pause >= deadline) throw error
      await sleep(pause, abort.signal)
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function requestJson(req: Request): Promise<unknown> {
  return parseJson(await request(req))
}

export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch (e) {
    throw new IntegrationError('parse', (e as Error).message)
  }
}

interface Outcome {
  body: string
  error: IntegrationError | null
  /** Milliseconds until another try makes sense; undefined: soon; null: it would fail again. */
  wait: number | null | undefined
}

async function attempt(req: Request, signal: AbortSignal, timer: NodeJS.Timeout): Promise<Outcome> {
  const failed = (error: IntegrationError, wait?: number | null): Outcome => ({ body: '', error, wait })
  try {
    const res = await follow(req, signal)
    const body = req.tail && res.ok ? await readTail(res, req.tail, timer) : await readBounded(res)
    // Azure DevOps answers a refused token with "203" and a sign-in page.
    if ((res.ok && res.status !== 203) || res.status === req.reads) return { body, error: null, wait: null }
    return failed(refusal(res, body), BUSY.has(res.status) ? retryAfter(res) : null)
  } catch (e) {
    if (e instanceof IntegrationError) return failed(e, null)
    if (signal.aborted) return failed(new IntegrationError('network', 'timed out'), null)
    const { message, code } = networkCause(e)
    return failed(new IntegrationError('network', message), DROPPED.has(code) ? undefined : null)
  }
}

/** Follows redirects of a GET itself: `fetch` would hand tokens in headers other than `Authorization` to any host. */
async function follow(req: Request, signal: AbortSignal): Promise<Response> {
  const method = req.method ?? 'GET'
  let url = new URL(req.url)
  let headers = req.headers ?? {}
  for (let hops = 0; ; hops++) {
    const res = await fetch(url, {
      method,
      headers: { 'User-Agent': 'Cosmo', Accept: 'application/json', ...(req.json === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: req.json === undefined ? null : JSON.stringify(req.json),
      redirect: 'manual',
      signal
    })
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!location || method !== 'GET' || hops >= MAX_REDIRECTS) return res
    await res.body?.cancel()
    const next = new URL(location, url)
    if (!sameHost(url, next)) headers = {}
    url = next
  }
}

/** The same server, or the same name moving from http to https. */
function sameHost(from: URL, to: URL): boolean {
  return from.origin === to.origin || (from.hostname === to.hostname && from.protocol === 'http:' && to.protocol === 'https:' && to.port === '')
}

async function readBounded(res: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body ?? []) {
    size += chunk.length
    if (size > MAX_BYTES) throw new IntegrationError('network', `the answer is larger than ${MAX_BYTES / 1024 / 1024} MB`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString()
}

/** The last `keep` bytes, however long the whole is; the time limit starts again with every piece that comes. */
async function readTail(res: Response, keep: number, timer: NodeJS.Timeout): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body ?? []) {
    timer.refresh()
    chunks.push(chunk)
    size += chunk.length
    while (size - chunks[0]!.length >= keep) size -= chunks.shift()!.length
  }
  return Buffer.concat(chunks).subarray(-keep).toString()
}

function refusal(res: Response, body: string): IntegrationError {
  const { status } = res
  if (status === 203) return new IntegrationError('unauthorized', '', status)
  if (status === 404) return new IntegrationError('not_found', '', status)
  const location = res.headers.get('location')
  const detail = status < 400 && location ? `moved to ${location}` : errorDetail(body)
  if (status === 401 || status === 403) return new IntegrationError('unauthorized', detail, status)
  return new IntegrationError('api', detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`, status)
}

/** What `Retry-After` asks for, in milliseconds. */
function retryAfter(res: Response): number | undefined {
  const value = res.headers.get('retry-after')
  if (!value) return undefined
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(ms) ? undefined : Math.max(0, ms)
}

/** `fetch failed` says nothing: the reason is in the cause, or in the first of several (one per address tried). */
function networkCause(e: unknown): { message: string; code: string } {
  let cause = e as { message?: string; code?: string; cause?: unknown; errors?: unknown[] }
  while (cause.cause || cause.errors?.length) cause = (cause.cause ?? cause.errors![0]) as typeof cause
  return { message: cause.message || cause.code || String(e), code: cause.code ?? '' }
}

const ERROR_FIELDS = ['errorMessages', 'errors', 'message', 'error', 'error_description', 'detail']

/** The readable part of an error body: the fields these APIs put it in, or the first line of plain text. */
export function errorDetail(body: string): string {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    const line = body.split('\n').find((l) => l.trim())?.trim() ?? ''
    return line.startsWith('<') ? '' : clip(line, 200)
  }
  return clip(readable(value, false).trim(), 200)
}

function readable(value: unknown, nested: boolean): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return first(value, (v) => readable(v, true))
  if (value === null || typeof value !== 'object') return ''
  const object = value as Record<string, unknown>
  const known = first(ERROR_FIELDS, (key) => readable(object[key], true))
  if (known || !nested) return known
  // {"title": ["is too short"]}: the field, and what is wrong with it.
  return first(Object.entries(object), ([key, v]) => {
    const text = readable(v, true)
    return text && `${key}: ${text}`
  })
}

function first<T>(items: readonly T[], text: (item: T) => string): string {
  for (const item of items) {
    const found = text(item)
    if (found) return found
  }
  return ''
}

/** The calls a REST service needs: over HTTP, or through a command that signs them (`glab api`). */
export interface Rest {
  get(path: string): Promise<unknown>
  send(method: Exclude<Method, 'GET'>, path: string, json: unknown): Promise<unknown>
  /** The last `bytes` of a plain text answer. */
  tail(path: string, bytes: number): Promise<string>
}

/** A REST API: where it is, and the headers that sign every request to it. */
export class HttpRest implements Rest {
  constructor(
    private readonly base: string,
    private readonly headers: Record<string, string>
  ) {}

  get(path: string): Promise<unknown> {
    return requestJson({ url: this.base + path, headers: this.headers })
  }

  async send(method: Exclude<Method, 'GET'>, path: string, json: unknown): Promise<unknown> {
    const body = await request({ method, url: this.base + path, headers: this.headers, json })
    return body.trim() ? parseJson(body) : null
  }

  tail(path: string, bytes: number): Promise<string> {
    return request({ url: this.base + path, headers: this.headers, tail: bytes })
  }
}

/** A list the service gives in pages of `size`: from page 1 on until one is not full, or `max` items are there. */
export async function allPages<T>(size: number, max: number, page: (n: number) => Promise<T[]>): Promise<T[]> {
  const items: T[] = []
  for (let n = 1; items.length < max; n++) {
    const more = await page(n)
    items.push(...more)
    if (more.length < size) break
  }
  return items.slice(0, max)
}

/** `Basic` with a user name, `Bearer` for a token alone. */
export function authorization(user: string, token: string): string {
  return user.trim() ? `Basic ${Buffer.from(`${user.trim()}:${token.trim()}`).toString('base64')}` : `Bearer ${token.trim()}`
}
