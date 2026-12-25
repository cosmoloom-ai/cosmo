import type { LogEntry } from '../../shared/browser'

/** Lines that are kept: a page that logs without end must not fill the memory. */
const MOST = 400
const LONGEST = 2000
const LEVELS: Record<string, LogEntry['level']> = { error: 'error', warning: 'warning' }

/** A request a script of the page sent. */
export interface Sent {
  method: string
  url: string
  status: number
  count: number
}
const MOST_SENT = 60

/** A request of a script that was to change something, and did not. */
export interface Refused {
  /** `POST http://localhost:8080/api/orders` */
  request: string
  /** Its status, or why no answer came. */
  why: string
  at: number
}

const isError = ({ level }: LogEntry): boolean => level === 'error' || level === 'request'

/** A line of the log as an agent reads it. */
export const lineOf = ({ level, text, source, count }: LogEntry): string =>
  `${level === 'request' ? `failed request: ${text} ${source}` : `${level}: ${text.slice(0, 600)}${source ? ` (${source})` : ''}`}${count > 1 ? ` ×${count}` : ''}`

/** What a page wrote to its console, what its scripts asked for and which requests failed, since it was opened. */
export class PageLog {
  entries: LogEntry[] = []
  requests: Sent[] = []
  /** Requests of scripts that are still out, and since when. */
  private readonly out = new Map<number, number>()
  /** The last request that was to change something, when it was refused and none has gone through since. */
  refused: Refused | null = null
  private made = 0
  /** The last line that was there when the page set out for another one. */
  private before = 0
  errors = 0
  warnings = 0
  /** All errors there ever were, to tell which are new. */
  everErrors = 0

  constructor(private readonly changed: () => void) {}

  console(level: string, message: string, source: string, line: number): void {
    // The failed request itself is in the list. The other one is about how Cosmo was started, not about the page.
    if (message.startsWith('Failed to load resource:') || message.includes('Electron Security Warning')) return
    this.add(LEVELS[level] ?? 'info', message, source ? `${source.replace(/[?#].*$/, '')}${line ? `:${line}` : ''}` : '')
  }

  request(url: string, why: string): void {
    this.add('request', why, url)
  }

  /** A script sent a request. */
  asked(id: number): void {
    this.out.set(id, performance.now())
  }

  /** What came of it: its status, or why there was no answer; null when the page gave it up itself. */
  answered(id: number, method: string, url: string, result: number | string | null): void {
    this.out.delete(id)
    if (typeof result === 'number') this.sent(method, url, result)
    if (result === null || /^(GET|HEAD|OPTIONS)$/.test(method)) return
    const isRefused = typeof result === 'string' || result >= 400
    this.refused = isRefused ? { request: `${method} ${url.length > 300 ? `${url.slice(0, 300)}…` : url}`, why: String(result), at: performance.now() } : null
  }

  /** Whether an answer is still to come to something a script sent after `since`. An older one can be a stream that never ends. */
  isWaiting(since: number): boolean {
    return [...this.out.values()].some((at) => at >= since)
  }

  /** Only kept: nobody is shown these. */
  private sent(method: string, url: string, status: number): void {
    const last = this.requests.at(-1)
    if (last?.url === url && last.method === method && last.status === status) last.count++
    else this.requests.push({ method, url: url.length > 300 ? `${url.slice(0, 300)}…` : url, status, count: 1 })
    if (this.requests.length > MOST_SENT) this.requests.shift()
  }

  /** The last `n` errors, a repeated one once and no more than `most`: failed requests first, they are mostly why the others came. */
  latest(n: number, most: number): LogEntry[] {
    const found: LogEntry[] = []
    for (let i = this.entries.length - 1, left = n; i >= 0 && left > 0; i--) {
      const entry = this.entries[i]!
      if (!isError(entry)) continue
      found.unshift(entry)
      left -= entry.count
    }
    return found.sort((a, b) => Number(b.level === 'request') - Number(a.level === 'request')).slice(0, most)
  }

  private add(level: LogEntry['level'], text: string, source: string): void {
    const at = Date.now()
    const last = this.entries.at(-1)
    if (level === 'error' || level === 'request') {
      this.errors++
      this.everErrors++
    }
    if (level === 'warning') this.warnings++
    const cut = text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text
    if (last && last.level === level && last.text === cut && last.source === source) this.entries[this.entries.length - 1] = { ...last, count: last.count + 1, at }
    else this.entries.push({ id: ++this.made, level, text: cut, source, count: 1, at })
    if (this.entries.length > MOST) this.entries.splice(0, this.entries.length - MOST)
    this.changed()
  }

  /** The page sets out for another one. It can be a download, and then it stays as it is. */
  leaves(): void {
    this.before = this.made
    this.requests = []
    this.out.clear()
    this.refused = null
  }

  /** Another page is there: what the one before wrote goes, what the new one could not load stays. */
  arrived(): void {
    this.entries = this.entries.filter(({ id }) => id > this.before)
    const count = (levels: readonly LogEntry['level'][]): number => this.entries.reduce((sum, { level, count }) => sum + (levels.includes(level) ? count : 0), 0)
    this.errors = count(['error', 'request'])
    this.warnings = count(['warning'])
    this.changed()
  }

  clear(): void {
    this.entries = []
    this.requests = []
    this.errors = this.warnings = 0
    this.changed()
  }
}
