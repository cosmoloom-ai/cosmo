import fs from 'node:fs'
import { sleep } from '../core/util/async'

/** Looked at again this often where the system does not tell about changes (network drives, WSL shares). */
const FALLBACK_MS = 1000

/** What `look` finds, tried again whenever something in `folder` changes; null when it found nothing within `limitMs`. */
export async function waitFor<T>(folder: string, limitMs: number, look: () => T | null): Promise<T | null> {
  const deadline = performance.now() + limitMs
  let changed = new AbortController()
  const watcher = watch(folder, () => changed.abort())
  try {
    for (;;) {
      // Set before looking, so a change while looking is not missed.
      changed = new AbortController()
      const found = look()
      if (found !== null) return found
      const left = deadline - performance.now()
      if (left <= 0) return null
      await sleep(Math.min(left, FALLBACK_MS), changed.signal)
    }
  } finally {
    watcher?.close()
  }
}

function watch(folder: string, onChange: () => void): fs.FSWatcher | null {
  try {
    fs.mkdirSync(folder, { recursive: true })
    return fs.watch(folder, onChange).on('error', () => {})
  } catch {
    return null
  }
}
