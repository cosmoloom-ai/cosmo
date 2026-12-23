/**
 * Which lines of a diff an agent wrote. An agent's session records what it changes in files; the lines those changes added are the
 * agent's, and an added line of a diff with the same text is marked as its own. A human edit changes the text, so the line no longer
 * matches and counts as human again. Attribution stays on this machine, except for `exportJson`.
 */
import path from 'node:path'
import type { DiffLine } from './git'
import type { ChatEntry, DiffHunk } from './session/types'
import { comparable } from './util/paths'

const WINDOWS = process.platform === 'win32'

/** The text of an added line (without trailing blanks) → the agent that wrote it last. */
type Written = Map<string, string>

/** A file an agent named, relative to the checkout `cwd` with `/` (lower case on Windows); null when it is outside. */
export function fileKey(cwd: string, file: string): string | null {
  let relative = file.replaceAll('\\', '/')
  if (path.isAbsolute(file)) {
    const [full, root] = [comparable(file), `${comparable(cwd)}/`]
    if (!full.startsWith(root)) return null
    relative = full.slice(root.length)
  }
  const key = path.posix.normalize(relative)
  if (key === '.' || key === '..' || key.startsWith('../')) return null
  return WINDOWS ? key.toLowerCase() : key
}

/** Whether a line says nothing by itself: blank, or only brackets and punctuation. */
const trivial = (text: string): boolean => !/[\p{Alphabetic}\p{N}]/u.test(text)

/** What agents wrote in one checkout. */
export class AgentLines {
  private files = new Map<string, Written>()

  isEmpty(): boolean {
    return this.files.size === 0
  }

  /** Record one change an agent made to `file`. */
  addEdit(cwd: string, agent: string, file: string, hunks: DiffHunk[]): void {
    const key = fileKey(cwd, file)
    if (key === null) return
    let written = this.files.get(key)
    if (!written) this.files.set(key, (written = new Map()))
    for (const hunk of hunks) for (const line of hunk.lines) if (line.kind === 'added') written.set(line.text.trimEnd(), agent)
  }

  /** Record every change in a session's chat, or in the entries added to it since the last time. */
  addChat(cwd: string, agent: string, entries: readonly ChatEntry[]): void {
    for (const { item } of entries) if (item.type === 'diff') this.addEdit(cwd, agent, item.file, item.hunks)
  }

  /** The agent of each line of `diff` (a diff of `file`), null for the lines no agent wrote. */
  mark(file: string, diff: readonly DiffLine[]): (string | null)[] {
    const key = file.replaceAll('\\', '/')
    const written = this.files.get(WINDOWS ? key.toLowerCase() : key)
    return written ? mark(diff, written) : diff.map(() => null)
  }
}

function mark(diff: readonly DiffLine[], written: Written): (string | null)[] {
  const agents = diff.map((l) => (l.kind === 'added' && !trivial(l.text) ? (written.get(l.text.trimEnd()) ?? null) : null))
  // A trivial line is the agent's when it is in its change and beside a line of the agent's: the nearest line with content before
  // it in the same run of added lines, else the nearest after it.
  const before = nearest(diff, agents, false)
  const after = nearest(diff, agents, true)
  return diff.map((l, i) => (l.kind === 'added' && trivial(l.text) && written.has(l.text.trimEnd()) ? (before[i] ?? after[i] ?? null) : agents[i]!))
}

/** For each line, the agent of the nearest line with content on one side of it, within its run of added lines. */
function nearest(diff: readonly DiffLine[], agents: (string | null)[], backwards: boolean): (string | null)[] {
  const out = new Array<string | null>(diff.length).fill(null)
  let agent: string | null = null
  for (let n = 0; n < diff.length; n++) {
    const i = backwards ? diff.length - 1 - n : n
    if (diff[i]!.kind !== 'added') agent = null
    else if (!trivial(diff[i]!.text)) agent = agents[i]!
    out[i] = agent
  }
  return out
}

/** The attribution of some files' diffs, with new-side line numbers: `{ kind, base, files: [{ path, lines: [{ line, agent }] }] }`. */
export function exportJson(base: string | null, files: [path: string, diff: DiffLine[]][], agents: AgentLines): string {
  const attributed = files.map(([file, diff]) => {
    const marks = agents.mark(file, diff)
    return { path: file, lines: diff.flatMap((l, i) => (l.new_no !== null && marks[i] ? [{ line: l.new_no, agent: marks[i] }] : [])) }
  })
  return JSON.stringify({ kind: 'cosmo-ai-attribution', base, files: attributed.filter((f) => f.lines.length) }, null, 2)
}
