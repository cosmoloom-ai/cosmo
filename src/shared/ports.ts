import type { Owner } from './programs'

/** A port a program of this computer listens on. */
export interface PortRow {
  /** The process and the port. */
  key: string
  port: number
  /** Null: another user's, which the system does not tell. */
  pid: number | null
  /** `vite`; empty when it is not known. */
  program: string
  /** What runs it (`node`), when that is another program. */
  runtime: string | null
  /** The folder it runs in, as it is read (`~/code/shop`). */
  folder: string | null
  /** Other computers can reach it. */
  open: boolean
  /** The session or the terminal that started it. */
  owner: Owner | null
  /** It goes on although the session or the terminal that started it has ended. */
  left: boolean
  /** The open workspace it belongs to; null: none. */
  root: string | null
  /** The worktree it runs in, when that is not the workspace's own folder. */
  tree: string | null
  /** Cosmo's own: it cannot be stopped here. */
  own: boolean
}

export interface PortList {
  rows: PortRow[]
  /** The last look failed, with why. */
  error: string | null
}

/** What usually listens there, for a port of another machine, whose programs are not told. */
export const USUAL: Readonly<Record<number, string>> = {
  22: 'SSH', 53: 'DNS', 80: 'HTTP', 443: 'HTTPS', 1433: 'SQL Server', 3306: 'MySQL', 5432: 'PostgreSQL', 5672: 'RabbitMQ', 6379: 'Redis', 8080: 'HTTP', 9200: 'Elasticsearch', 11434: 'Ollama', 27017: 'MongoDB'
}

/** Where a browser finds what listens on a port of this computer. */
export const addressOf = (port: number): string => (port === 443 || port === 8443 ? `https://localhost${port === 443 ? '' : `:${port}`}` : port === 80 ? 'http://localhost' : `http://localhost:${port}`)

/** What answers there is not for a browser: databases, queues, ssh. */
const NOT_FOR_BROWSERS = new Set([22, 53, 1433, 3306, 5432, 5672, 6379, 27017])
export const isForBrowsers = (port: number): boolean => !NOT_FOR_BROWSERS.has(port)
