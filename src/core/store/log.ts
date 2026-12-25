import fs from 'node:fs'
import path from 'node:path'
import { configDir } from '../config/dir'

export type LogLevel = 'off' | 'warn' | 'debug'

const ORDER: Record<LogLevel, number> = { off: 0, warn: 1, debug: 2 }
const MAX_BYTES = 1 << 20
/** Older logs kept: `cosmo.log.1`, `cosmo.log.2`. */
const KEEP = 2

// The terminal this program was started from is gone, or nobody reads there any more: warning about that would fail the same way, without end.
process.stderr.on('error', () => {})

/** How much is logged: `COSMO_LOG=off|warn|debug`. */
export function logLevel(): LogLevel {
  switch ((process.env.COSMO_LOG ?? '').trim().toLowerCase()) {
    case 'off':
    case 'none':
    case '0':
      return 'off'
    case 'debug':
    case 'trace':
    case 'all':
      return 'debug'
    default:
      return 'warn'
  }
}

/** This program's log: `cosmo.log` for the app, `cosmo-cli.log` for the `cosmo` command (`out/main/cli.js`). */
export function logPath(): string {
  const command = ['cosmo', 'cli'].includes(path.parse(process.argv[1] ?? '').name)
  return path.join(configDir(), command ? 'cosmo-cli.log' : 'cosmo.log')
}

/** The log files there are, newest first. */
export function logFiles(): string[] {
  const file = logPath()
  return [file, ...Array.from({ length: KEEP }, (_, i) => `${file}.${i + 1}`)].filter((f) => fs.existsSync(f))
}

/** A warning for the log, never a popup: stderr and the log file. */
export function logWarn(message: string): void {
  write('warn', message)
}

/** A note kept only with `COSMO_LOG=debug`. */
export function logDebug(message: string): void {
  write('debug', message)
}

function write(level: 'warn' | 'debug', message: string): void {
  if (ORDER[level] > ORDER[logLevel()]) return
  process.stderr.write(`cosmo: ${message}\n`)
  const file = logPath()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) rotate(file)
    fs.appendFileSync(file, `${Math.floor(Date.now() / 1000)}${level === 'debug' ? ' debug' : ''} ${message}\n`)
  } catch {
    // A log that cannot be written is no reason to stop.
  }
}

function rotate(file: string): void {
  for (let i = KEEP; i >= 1; i--) {
    const from = i === 1 ? file : `${file}.${i - 1}`
    if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i}`)
  }
}
