import fs from 'node:fs'

/**
 * What blocks the event loop, for development. `COSMO_PERF_TRACE=<file>` appends a line per hit to that file; any other
 * value writes to stderr. When it is not set nothing is measured.
 */
const target = process.env.COSMO_PERF_TRACE || null
/** Shorter than this, file reads are too many and too cheap to list. */
const QUICK_MS = 1

function say(line: string): void {
  if (target && /[/\\]/.test(target)) fs.appendFile(target, `[perf] ${line}\n`, () => {})
  else process.stderr.write(`[perf] ${line}\n`)
}

/** `run()`, noting its time when tracing and it took long enough to matter. */
export function timed<T>(what: string, detail: string, run: () => T): T {
  if (!target) return run()
  const from = performance.now()
  try {
    return run()
  } finally {
    const took = performance.now() - from
    if (took >= QUICK_MS) say(`${took.toFixed(2).padStart(8)} ms  ${what.padEnd(8)} ${detail}`)
  }
}
