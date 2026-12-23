import { Worker } from 'node:worker_threads'

/** What a worker is started with. */
interface Task {
  root: string
  source: string
  flags: string
  /** Files larger than this are skipped: logs and generated data. */
  maxBytes: number
  /** A query without a pattern: a file that does not contain it anywhere needs no look at its lines. */
  plain: boolean
}

/** The lines with matches of a file: number (from 1), text, and where the matches are. */
export type LineHit = [line: number, text: string, ranges: [start: number, end: number][]]
export type FileHits = { path: string; lines: LineHit[] }

/**
 * Runs in the worker: gets lists of files (relative to the root) and answers each with what it found in them. It is sent
 * there as source text, so it uses nothing from outside.
 */
function searchFiles(): void {
  const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads')
  const { readFileSync, statSync } = process.getBuiltinModule('node:fs')
  const { join } = process.getBuiltinModule('node:path')
  const { root, source, flags, maxBytes, plain } = workerData as Task
  const pattern = new RegExp(source, flags)

  const read = (file: string): string | null => {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > maxBytes) return null
    const bytes = readFileSync(file)
    const mark = bytes[0]! * 256 + bytes[1]!
    if (mark === 0xfffe || mark === 0xfeff) return new TextDecoder(mark === 0xfffe ? 'utf-16le' : 'utf-16be').decode(bytes)
    // A zero byte early on: not a text.
    return bytes.subarray(0, 8000).includes(0) ? null : new TextDecoder().decode(bytes)
  }
  const find = (text: string): LineHit[] => {
    if (plain && text.search(pattern) < 0) return []
    const hits: LineHit[] = []
    text.split('\n').forEach((raw, i) => {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      const ranges = Array.from(line.matchAll(pattern), (m): [number, number] => [m.index, m.index + m[0].length]).filter(([start, end]) => end > start)
      if (ranges.length) hits.push([i + 1, line, ranges])
    })
    return hits
  }
  parentPort!.on('message', (paths: string[]) => {
    const found: FileHits[] = []
    for (const path of paths) {
      try {
        const text = read(join(root, path))
        const lines = text === null ? [] : find(text)
        if (lines.length) found.push({ path, lines })
      } catch {
        // Gone meanwhile, or not ours to read.
      }
    }
    parentPort!.postMessage(found)
  })
}

export const startWorker = (task: Task): Worker => new Worker(`(${searchFiles.toString()})()`, { eval: true, workerData: task })
