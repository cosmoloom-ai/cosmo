import fs from 'node:fs'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { spawn } from '../process'
import { ancestors } from '../util/paths'
import { type FileMatches, type Match, matchesOf, type Results } from './found'
import { globsOf, type Options } from './options'

/** ripgrep's arguments for `query` under `target` (it runs in the root). */
export function rgArgs(query: string, target: string, o: Options, inRepository: boolean): string[] {
  const args = ['--no-config', '--json', '--hidden', '--no-messages', '--crlf', '--max-filesize', '5M']
  // Else it reads `.gitignore` only in a repository.
  if (!inRepository) args.push('--no-require-git')
  if (!o.case_sensitive) args.push('--ignore-case')
  if (o.whole_word) args.push('--word-regexp')
  if (!o.regex) args.push('--fixed-strings')
  for (const glob of globsOf(o)) args.push('--glob', glob)
  return [...args, '--glob', '!{.git,.jj}', '--', query, target]
}

/** Search with ripgrep; it is stopped as soon as the results are full or the signal comes. */
export async function searchWithRipgrep(root: string, scope: string, query: string, o: Options, results: Results, signal?: AbortSignal): Promise<void> {
  const inRepository = [...ancestors(root)].some((dir) => fs.existsSync(path.join(dir, '.git')))
  const child = spawn('rg', rgArgs(query, scope ? `./${scope}` : '.', o, inRepository), { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
  const stop = (): void => void child.kill()
  signal?.addEventListener('abort', stop)
  const ended = new Promise<number | null>((done, fail) => child.on('error', fail).on('close', done))
  // Awaited below, once the output is read.
  ended.catch(() => {})
  let complaint = ''
  child.stderr!.setEncoding('utf8').on('data', (text: string) => (complaint = (complaint + text).slice(0, 10_000)))
  try {
    let matches: Match[] = []
    for await (const line of lines(child.stdout!)) {
      const event = JSON.parse(line) as RgEvent
      if (event.type === 'match') matches.push(...matchesIn(event.data))
      if (event.type !== 'end') continue
      if (matches.length) results.add({ path: pathOf(event.data.path), matches } satisfies FileMatches)
      matches = []
      if (results.full()) {
        results.truncated = true
        stop()
        break
      }
    }
    const code = await ended
    // 2: it could not search, or not everywhere (then it says nothing, for `--no-messages`).
    if (code === 2 && complaint.trim()) throw new Error(complaint.trim().replace(/^rg: /, ''))
  } finally {
    // Also after an error of ours: nobody reads it any more.
    stop()
    signal?.removeEventListener('abort', stop)
  }
}

/** Text ripgrep gives as it is, or in base64 when it is not UTF-8. */
type RgText = { text: string } | { bytes: string }

type RgEvent =
  | { type: 'match'; data: { path: RgText; lines: RgText; line_number: number; submatches: { start: number; end: number }[] } }
  | { type: 'end'; data: { path: RgText } }
  | { type: 'begin' | 'context' | 'summary' }

const bytesOf = (t: RgText): Buffer => ('text' in t ? Buffer.from(t.text) : Buffer.from(t.bytes, 'base64'))
const pathOf = (t: RgText): string => bytesOf(t).toString('utf8').replaceAll(path.sep, '/').replace(/^\.\//, '')

function matchesIn({ lines, line_number, submatches }: Extract<RgEvent, { type: 'match' }>['data']): Match[] {
  const bytes = bytesOf(lines)
  const text = bytes.toString('utf8')
  // ripgrep counts bytes.
  const offset = bytes.length === text.length ? (n: number) => n : (n: number) => bytes.toString('utf8', 0, n).length
  return matchesOf(line_number, text, submatches.filter((m) => m.end > m.start).map((m) => [offset(m.start), offset(m.end)] as const))
}

/** The lines of a stream. (`readline` would also break them at U+2028, which JSON has inside texts.) */
async function* lines(stream: Readable): AsyncGenerator<string> {
  let rest: Buffer[] = []
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let from = 0
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      yield Buffer.concat([...rest, chunk.subarray(from, end)]).toString('utf8')
      rest = []
      from = end + 1
    }
    if (from < chunk.length) rest.push(chunk.subarray(from))
  }
}
