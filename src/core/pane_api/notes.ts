import { invalid } from './errors'
import { type Status, STATUSES } from './status'

const MAX_TOKENS = 32
const MAX_TOKENS_PER_CALL = 16
const MAX_SOURCES = 32
const MAX_TTL_MS = 24 * 3600 * 1000
const MAX_TEXT = 80

/** Display text: control characters become spaces, runs of space collapse, at most 80 characters. */
export function cleanText(s: string): string {
  const text = s.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  return text.length <= MAX_TEXT ? text : [...text].slice(0, MAX_TEXT).join('')
}

/** What `*.annotate` takes, next to `source`. */
export interface Annotation {
  source?: unknown
  title?: unknown
  agent_label?: unknown
  status_text?: unknown
  tokens?: unknown
  clear?: unknown
  seq?: unknown
  ttl_ms?: unknown
}

/** The notes as a record field. */
export interface NotesRecord {
  title?: string
  agent_label?: string
  status_text?: Partial<Record<Status, string>>
  tokens?: Record<string, string>
}

interface Expiring<T> {
  value: T
  /** Unix milliseconds. */
  until: number
}

type Labels = Pick<NotesRecord, 'title' | 'agent_label' | 'status_text'>

const LABELS = ['title', 'agent_label', 'status_text'] as const

const entries = (raw: unknown): [string, unknown][] => (typeof raw === 'object' && raw !== null ? Object.entries(raw) : [])

/** Display-only notes on a terminal, agent or workspace: they are shown, never read as the agent's state. */
export class Notes {
  private readonly labels = new Map<keyof Labels, Expiring<Labels[keyof Labels]>>()
  private readonly tokens = new Map<string, Expiring<string>>()
  /** The last number taken, per source. */
  private readonly seen = new Map<string, number>()

  /**
   * Apply an annotate request; nothing of a wrong one is applied. With `labels` false only tokens change. Returns
   * whether anything changed; a call numbered lower than its source's last one changes nothing.
   */
  annotate(p: Annotation, labels: boolean, now = Date.now()): boolean {
    const until = now + ttl(p.ttl_ms)
    const tokens = readTokens(p.tokens)
    const wanted = labels ? readLabels(p) : new Map<keyof Labels, Labels[keyof Labels] | null>()
    const expired = this.expire(now)
    const added = [...tokens].filter(([name, value]) => value !== null && !this.tokens.has(name)).length
    const removed = [...tokens].filter(([name, value]) => value === null && this.tokens.has(name)).length
    if (this.tokens.size + added - removed > MAX_TOKENS) throw invalid(`at most ${MAX_TOKENS} tokens`)
    if (!this.takeNumber(p.source, p.seq)) return expired

    const changes = [...wanted].map(([field, value]) => put(this.labels, field, value, until))
    changes.push(...[...tokens].map(([name, value]) => put(this.tokens, name, value, until)))
    return expired || changes.includes(true)
  }

  /** Forget what expired; whether anything did. */
  expire(now = Date.now()): boolean {
    let any = false
    for (const map of [this.labels, this.tokens] as Map<string, Expiring<unknown>>[])
      for (const [name, { until }] of map) if (now >= until) any = map.delete(name)
    return any
  }

  /** When the next note expires (Unix milliseconds); `null` when none does. */
  nextExpiry(): number | null {
    const next = Math.min(...[...this.labels.values(), ...this.tokens.values()].map((x) => x.until))
    return Number.isFinite(next) ? next : null
  }

  isEmpty(): boolean {
    return this.labels.size + this.tokens.size === 0
  }

  /** The notes as a record field (`null` when there are none). */
  asJson(): NotesRecord | null {
    if (this.isEmpty()) return null
    const labels: Labels = Object.fromEntries([...this.labels].map(([field, x]) => [field, x.value]))
    if (!this.tokens.size) return labels
    return { ...labels, tokens: Object.fromEntries([...this.tokens].map(([name, x]) => [name, x.value])) }
  }

  private takeNumber(source: unknown, n: unknown): boolean {
    if (typeof source !== 'string' || !/^[A-Za-z0-9:._-]{1,80}$/.test(source)) throw invalid('`source`: 1 to 80 letters, digits, `:`, `.`, `_` or `-`')
    if (typeof n !== 'number') return true
    const last = this.seen.get(source)
    if (last !== undefined && n <= last) return false
    if (last === undefined && this.seen.size >= MAX_SOURCES) throw invalid('too many numbered sources')
    this.seen.set(source, n)
    return true
  }
}

/** Set `name`, or remove it with `null`; whether that changed what is shown. */
function put<K, V>(map: Map<K, Expiring<V>>, name: K, value: V | null, until: number): boolean {
  if (value === null) return map.delete(name)
  const same = JSON.stringify(map.get(name)?.value) === JSON.stringify(value)
  map.set(name, { value, until })
  return !same
}

function ttl(raw: unknown): number {
  if (typeof raw !== 'number') return Infinity
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_TTL_MS) throw invalid(`\`ttl_ms\` is 1 to ${MAX_TTL_MS}`)
  return raw
}

/** The tokens to set; `null` removes one. */
function readTokens(raw: unknown): Map<string, string | null> {
  const given = entries(raw)
  if (given.length > MAX_TOKENS_PER_CALL) throw invalid(`at most ${MAX_TOKENS_PER_CALL} tokens per call`)
  const odd = given.find(([name]) => !/^[A-Za-z0-9_-]{1,32}$/.test(name))
  if (odd) throw invalid(`token \`${odd[0]}\`: 1 to 32 letters, digits, \`_\` or \`-\``)
  return new Map(given.map(([name, v]) => [name, (typeof v === 'string' && cleanText(v)) || null]))
}

/** The labels to set; `null` clears one. */
function readLabels(p: Annotation): Map<keyof Labels, Labels[keyof Labels] | null> {
  const out = new Map<keyof Labels, Labels[keyof Labels] | null>()
  const texts = entries(p.status_text).filter((e): e is [string, string] => typeof e[1] === 'string')
  const odd = texts.find(([s]) => !STATUSES.includes(s as Status))
  if (odd) throw invalid(`status_text \`${odd[0]}\`: idle, working, blocked, done or unknown`)
  for (const field of ['title', 'agent_label'] as const) if (typeof p[field] === 'string') out.set(field, cleanText(p[field]) || null)
  if (texts.length) out.set('status_text', Object.fromEntries(texts.map(([s, text]) => [s, cleanText(text)])))
  for (const field of LABELS) if (Array.isArray(p.clear) && p.clear.includes(field)) out.set(field, null)
  return out
}
