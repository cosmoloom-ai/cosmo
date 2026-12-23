/**
 * Conflict radar: while agents work side by side in their own worktrees, find the places two of them are changing at once, before
 * either one merges.
 *
 * A checkout's footprint is what it changed against the base branch, committed or not: the base lines each change replaces, and its
 * untracked files. Two footprints clash where they change the same lines, or lines with no unchanged line between them (a merge
 * would stop there), add the same new file, or one deletes a file the other edits. One file changed in parts far apart is the
 * milder "same file".
 *
 * Lines only compare when both sides count them in the same text: from the same merge base, or from two between which the file did
 * not change.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import * as git from '../git'
import { logWarn } from '../store'
import { mapLimit, sleep } from '../util/async'
import { Emitter } from '../util/emitter'
import { reason } from '../util/paths'
import { baseLines, changedBetween, Footprints, type Footprint, type Range, type Span, type Touch } from './footprint'

/**
 * How two checkouts meet in one file: `lines` (the same lines, or lines right next to each other), `both_added`, `delete_edit`,
 * `binary` (both change a binary file), or `same_file` (in parts apart, or lines that cannot be compared: worth a look).
 */
export type ClashKind = 'lines' | 'both_added' | 'delete_edit' | 'binary' | 'same_file'

/** `isConflict`: a merge would most likely stop on it. */
export const ClashKind = { isConflict: (kind: ClashKind): boolean => kind !== 'same_file' }

/** One file two checkouts both change. */
export interface Clash {
  path: string
  kind: ClashKind
  /** For `lines`: the base lines each side changes at the first place they meet. */
  lines: [mine: Range, theirs: Range] | null
}

/** A checkout to watch: an id the caller knows it by, and its folder. */
export interface Checkout {
  id: string
  path: string
}

/** Two checkouts that meet, by index into the list scanned. */
export interface Meeting {
  a: number
  b: number
  clashes: Clash[]
}

/** The last scan: the checkouts it looked at and where they meet. */
export interface Report {
  checkouts: Checkout[]
  meetings: Meeting[]
}

export const Report = {
  /** Where the checkout `id` meets others: the other's id and their clashes, `lines` as (its own, the other's). */
  of({ checkouts, meetings }: Report, id: string): [other: string, clashes: Clash[]][] {
    const me = checkouts.findIndex((c) => c.id === id)
    return meetings
      .filter((m) => m.a === me || m.b === me)
      .map(({ a, b, clashes }) => {
        if (a === me) return [checkouts[b]!.id, clashes]
        return [checkouts[a]!.id, clashes.map((c) => ({ ...c, lines: c.lines && [c.lines[1], c.lines[0]] }))]
      })
  }
}

/** Whether two changes would meet in a merge: they overlap, or no unchanged line lies between them. */
export function spansClash(a: Span, b: Span): boolean {
  const [first, second] = a[0] <= b[0] ? [a, b] : [b, a]
  // Unchanged lines are the even numbers after the first change.
  const nextLine = first[1] % 2 ? first[1] + 1 : first[1] + 2
  return second[0] <= nextLine
}

/** The first pair of changes that meet; both lists are in the file's order. */
function firstMeeting(a: Span[], b: Span[]): [Span, Span] | null {
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (spansClash(a[i]!, b[j]!)) return [a[i]!, b[j]!]
    if (a[i]![1] < b[j]![1]) i++
    else j++
  }
  return null
}

function meet(a: Touch, b: Touch, comparable: boolean): Omit<Clash, 'path'> | null {
  if (a.kind === 'deleted' && b.kind === 'deleted') return null
  if (a.kind === 'deleted' || b.kind === 'deleted') return { kind: 'delete_edit', lines: null }
  if (a.kind === 'added' && b.kind === 'added') return { kind: 'both_added', lines: null }
  if (a.kind === 'whole' || b.kind === 'whole') return { kind: 'binary', lines: null }
  const met = comparable && a.kind === 'lines' && b.kind === 'lines' && firstMeeting(a.spans, b.spans)
  return met ? { kind: 'lines', lines: [baseLines(met[0]), baseLines(met[1])] } : { kind: 'same_file', lines: null }
}

/**
 * The files two footprints share, conflicts first. `moved`: the files whose text differs between their bases (null: not known), so
 * their lines do not compare.
 */
export function compare(a: Footprint, b: Footprint, moved: ReadonlySet<string> | null): Clash[] {
  const found: Clash[] = []
  for (const [file, touch] of a.files) {
    const other = b.files.get(file)
    const clash = other && meet(touch, other, moved !== null && !moved.has(file))
    if (clash) found.push({ path: file, ...clash })
  }
  const rank = (c: Clash): number => (ClashKind.isConflict(c.kind) ? 0 : 1)
  return found.sort((x, y) => rank(x) - rank(y) || (x.path < y.path ? -1 : 1))
}

const conflicts = (meeting: Meeting): number => meeting.clashes.filter((c) => ClashKind.isConflict(c.kind)).length

/** Larger files are not compared: they count as different. */
const COMPARE_MAX = 4 << 20

/** Whether both checkouts have the same text there now (both ran the same install, say): that merges cleanly. */
async function sameContent(file: string, a: Checkout, b: Checkout): Promise<boolean> {
  const [x, y] = [path.join(a.path, file), path.join(b.path, file)]
  try {
    const [s, t] = await Promise.all([fsp.lstat(x), fsp.lstat(y)])
    if (!s.isFile() || !t.isFile() || s.size !== t.size || s.size > COMPARE_MAX || s.mode !== t.mode) return false
    const [p, q] = await Promise.all([fsp.readFile(x), fsp.readFile(y)])
    return p.equals(q)
  } catch {
    return false
  }
}

/** Git processes at a time. */
const AT_ONCE = 4

/** Scans the checkouts of one repository again and again, reading only what changed since the last time. */
export class Scanner {
  private footprints = new Footprints()
  private last: { checkouts: Checkout[]; prints: (Footprint | null)[]; meetings: Meeting[] } | null = null

  /** Every pair of checkouts that change a file in common. One that cannot be read (gone, not trusted) is left out. */
  async scan(checkouts: Checkout[], base: string): Promise<Meeting[]> {
    this.footprints.keep(new Set(checkouts.map((c) => c.path)))
    const commit = await this.commitOf(checkouts, base)
    if (!commit) return []
    const prints = await mapLimit(checkouts, AT_ONCE, (c) => this.footprints.of(c.path, commit).catch(() => null))
    const last = this.last
    if (last && last.prints.length === prints.length && prints.every((p, i) => p === last.prints[i] && checkouts[i]!.path === last.checkouts[i]!.path)) {
      return last.meetings
    }
    const pairs = checkouts.flatMap((_, a) => checkouts.slice(a + 1).map((_, i): [number, number] => [a, a + 1 + i]))
    const met = await mapLimit(pairs, AT_ONCE, ([a, b]) => this.pair(checkouts, prints, a, b))
    const meetings = met.filter((m) => m !== null).sort((x, y) => conflicts(y) - conflicts(x) || x.a - y.a || x.b - y.b)
    this.last = { checkouts, prints, meetings }
    return meetings
  }

  private async commitOf(checkouts: Checkout[], base: string): Promise<string | null> {
    for (const { path: dir } of checkouts) {
      const commit = await git.readBounded(dir, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).catch(() => '')
      if (commit.trim()) return commit.trim()
    }
    return null
  }

  private async pair(checkouts: Checkout[], prints: (Footprint | null)[], a: number, b: number): Promise<Meeting | null> {
    const [mine, theirs] = [prints[a], prints[b]]
    if (!mine || !theirs || [...mine.files.keys()].every((file) => !theirs.files.has(file))) return null
    const found = compare(mine, theirs, await moved(checkouts[a]!.path, mine.base, theirs.base))
    const clashes: Clash[] = []
    for (const clash of found) {
      if (clash.kind === 'delete_edit' || !(await sameContent(clash.path, checkouts[a]!, checkouts[b]!))) clashes.push(clash)
    }
    return clashes.length ? { a, b, clashes } : null
  }
}

async function moved(checkout: string, a: string | null, b: string | null): Promise<Set<string> | null> {
  if (a === null || b === null) return null
  return a === b ? new Set() : changedBetween(checkout, a, b)
}

/** The least time between two scans of one workspace. */
const MIN_GAP = 8000

const NOTHING: Report = { checkouts: [], meetings: [] }

/** A workspace's report, kept up to date in the background; `change` fires when it says something else. */
export class RadarCache extends Emitter<{ change: void }> {
  private report = NOTHING
  private wanted: { checkouts: Checkout[]; base: string } | null = null
  private running = false
  private round = 0
  private scanner = new Scanner()

  get(): Report {
    return this.report
  }

  /** Scan `checkouts` against `base` soon. With fewer than two nothing can meet, and the report empties at once. */
  refresh(checkouts: Checkout[], base: string): void {
    if (checkouts.length < 2) {
      this.wanted = null
      this.round++
      this.show(NOTHING)
      return
    }
    this.wanted = { checkouts, base }
    if (!this.running) void this.run()
  }

  private async run(): Promise<void> {
    this.running = true
    while (this.wanted) {
      const [{ checkouts, base }, round] = [this.wanted, this.round]
      this.wanted = null
      try {
        const meetings = await this.scanner.scan(checkouts, base)
        if (round === this.round) this.show({ checkouts, meetings })
      } catch (e) {
        logWarn(`conflict radar: ${reason(e)}`)
      }
      await sleep(MIN_GAP)
    }
    this.running = false
  }

  private show(report: Report): void {
    const ids = (r: Report): string => r.checkouts.map((c) => c.id).join('\0')
    const same = ids(report) === ids(this.report) && JSON.stringify(report.meetings) === JSON.stringify(this.report.meetings)
    this.report = report
    if (!same) this.emit('change')
  }
}

/** The most files a heads-up lists per other worktree. */
const HEADS_UP_FILES = 8

const range = ([from, to]: Range): string => (from === to ? `${from}` : `${from}-${to}`)

const WHAT: Record<ClashKind, string> = {
  lines: 'the same lines',
  both_added: 'you both add this file',
  delete_edit: 'one of you deletes it, the other changes it',
  binary: 'you both change this binary file',
  same_file: 'the same file, other parts'
}

/** What Cosmo tells the agents of a worktree when the user asks it to: which other branches (by name) change the same files, and where. */
export function headsUp(others: [name: string, clashes: Clash[]][]): string {
  const sections = others.map(([name, clashes]) => {
    const lines = clashes.slice(0, HEADS_UP_FILES).map(({ path: file, kind, lines: at }) => `- ${file}: ${at ? `lines ${range(at[0])} here, ${range(at[1])} there` : WHAT[kind]}`)
    if (clashes.length > HEADS_UP_FILES) lines.push(`- and ${clashes.length - HEADS_UP_FILES} more files`)
    return `\n${name}:\n${lines.join('\n')}\n`
  })
  return (
    "Heads-up from Cosmo's conflict radar: another task, in its own worktree, is changing the same code as you.\n" +
    `${sections.join('')}\n` +
    'Keep away from those lines if your task allows it. If it does not, finish what you have there, keep the change small, and tell me, so the two can be merged one after the other.'
  )
}
