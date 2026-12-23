import type { DiffLine as NumberedLine } from '../git'
import { linesOf } from './diff'
import type { ChatItem, DiffHunk } from './types'

/** What Cosmo replies to an approval asked with `cosmo ask --approval`. */
export const APPROVE = 'Approved. Go ahead.'
export const DENY = 'Denied. Do not do this; choose another way or stop.'

/** Lines of a file quoted into a message to an agent. */
export interface Quote {
  path: string
  start: number
  end: number
  lines: string[]
}

const QUOTED = /^(.+) \(lines? (\d+)(?:-(\d+))?\):\n(?:(`{3,})\n([^]*?)\n\4(?:\n|$))?([^]*)$/

export const Quote = {
  /** `7` or `3-9`. */
  range: (q: Quote): string => (q.start === q.end ? `${q.start}` : `${q.start}-${q.end}`),

  /** What the agent receives for the quote and a note. */
  prompt: (q: Quote, note: string): string => noteMessage(q.path, q.start, q.end, q.lines.join('\n'), note),

  /** The quote and note of a message `prompt` wrote (it shows as a card), or null. */
  parse(text: string): [Quote, string] | null {
    const m = QUOTED.exec(text)
    if (!m) return null
    const start = Number(m[2])
    return [{ path: m[1]!, start, end: m[3] ? Number(m[3]) : start, lines: m[5] === undefined ? [] : linesOf(m[5]) }, m[6]!.trim()]
  }
}

/** A line note or a selection for an agent: the file, the lines, the code and what the user wants. */
export function noteMessage(file: string, start: number, end: number, code: string, note: string): string {
  const head = `${file} (${start === end ? `line ${start}` : `lines ${start}-${end}`}):\n`
  if (!code.trim()) return head + note.trim()
  // Longer than any fence in the code itself.
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)))
  return `${head}${fence}\n${code.trimEnd()}\n${fence}\n${note.trim()}`
}

/** A `cosmo ask` as a chat card: up to four short `- option` lines of the question become its options. */
export function askItem(inboxItem: string, body: string, approval: boolean): ChatItem {
  const options: string[] = []
  const question: string[] = []
  for (const line of linesOf(body.trim())) {
    const option = /^\s*- (.*\S)/.exec(line)?.[1]?.trim()
    if (option && !approval && option.length < 60 && options.length < 4) options.push(option)
    else question.push(line)
  }
  const text = question.join('\n').trim()
  return { type: 'ask', item: inboxItem, approval, text, options, command: approval ? quotedCommand(text) : null, state: 'pending', reply: null }
}

/** The first command quoted in backticks: "Run `cargo test`?" gives `cargo test`. */
export function quotedCommand(text: string): string | null {
  return /`([^`]*)`/.exec(text)?.[1]?.trim() || null
}

const RANGE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** A chat diff's hunks as numbered lines, with how many were added and removed. A hunk that does not say where it is has no numbers. */
export function numberedLines(hunks: readonly DiffHunk[]): [lines: NumberedLine[], added: number, removed: number] {
  const out: NumberedLine[] = []
  let [added, removed] = [0, 0]
  for (const { header, lines } of hunks) {
    const range = RANGE.exec(header)
    let [oldNo, newNo] = range ? [Number(range[1]), Number(range[2])] : [NaN, NaN]
    const place = (n: number): number | null => (range ? n : null)
    if (header) out.push({ kind: 'hunk', old_no: null, new_no: null, text: header })
    for (const { kind, text } of lines) {
      out.push({ kind, old_no: kind === 'added' ? null : place(oldNo), new_no: kind === 'removed' ? null : place(newNo), text })
      if (kind !== 'added') oldNo++
      if (kind !== 'removed') newNo++
      if (kind === 'added') added++
      if (kind === 'removed') removed++
    }
  }
  return [out, added, removed]
}
