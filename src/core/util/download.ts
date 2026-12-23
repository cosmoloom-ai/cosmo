import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { VERSION } from '../version'
import { reason } from './paths'

/** Who asks: GitHub wants to know. */
export const HEADERS = { 'user-agent': `cosmo-desktop/${VERSION}` }

/** `fetch` only says "fetch failed"; the cause knows more. */
export function networkReason(e: unknown): string {
  const cause = e instanceof Error ? e.cause : undefined
  if (e instanceof Error && e.name === 'TimeoutError') return 'no answer in time'
  return reason(cause instanceof Error ? cause : e)
}

/** A file on the web that is known before it is loaded. */
export interface WebFile {
  url: string
  sha256: string
  /** null: only the server knows. */
  size: number | null
}

export interface Progress {
  signal: AbortSignal
  /** Called with the part of the download that is there, from 0 to 1. */
  progress(part: number): void
}

/** A download may take as long as it needs while data keeps coming. */
const SILENCE_MS = 60_000

/** Write the file to `dest`; throws unless it is the one that was named. What is left at `dest` then is the caller's to remove. */
export async function download({ url, sha256, size }: WebFile, dest: string, { signal, progress }: Progress): Promise<void> {
  const silent = new AbortController()
  const timer = setTimeout(() => silent.abort(new Error(`no data for ${SILENCE_MS / 1000} seconds`)), SILENCE_MS)
  const hash = createHash('sha256')
  let received = 0
  let all = size ?? 0
  const checked = async function* (chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const chunk of chunks) {
      timer.refresh()
      received += chunk.length
      if (received > (size ?? Infinity)) return
      hash.update(chunk)
      if (all > 0) progress(Math.min(1, received / all))
      yield chunk
    }
  }
  try {
    const stop = AbortSignal.any([signal, silent.signal])
    const res = await fetch(url, { headers: HEADERS, signal: stop })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    all ||= Number(res.headers.get('content-length'))
    await pipeline(res.body, checked, fs.createWriteStream(dest, { flush: true }), { signal: stop })
  } catch (e) {
    signal.throwIfAborted()
    throw new Error(`${url}: ${silent.signal.aborted ? reason(silent.signal.reason) : networkReason(e)}`, { cause: e })
  } finally {
    clearTimeout(timer)
  }
  if ((size !== null && received !== size) || hash.digest('hex') !== sha256.trim().toLowerCase()) throw new Error('the download is damaged (checksum mismatch)')
}
