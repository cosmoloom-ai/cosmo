import { naturalCmp } from '../files/text'

/** Matches a search returns at most: more than anyone reads in a list. */
export const MAX_RESULTS = 2500
/** Longest text kept for a result row. */
export const MAX_LINE = 400
/** What a clipped row shows before its match. */
const BEFORE = 60

/** One match: its line (from 1) and where it is in `text`, the line (or the part of a long one around the match). */
export interface Match {
  line: number
  start: number
  end: number
  text: string
}

export interface FileMatches {
  /** Relative to the workspace root, with `/`. */
  path: string
  matches: Match[]
}

export interface Found {
  /** In the order of their paths. */
  files: FileMatches[]
  total: number
  /** There may be more: the limit was reached, or the search was stopped. */
  truncated: boolean
}

/** Gathers matches up to a limit. */
export class Results {
  private readonly files: FileMatches[] = []
  private total = 0
  truncated = false

  constructor(
    private readonly max: number,
    private readonly onFound?: (file: FileMatches) => void
  ) {}

  full(): boolean {
    return this.total >= this.max
  }

  /** Add all matches of a file. One more than fits says that there are more. */
  add(file: FileMatches): void {
    const room = this.max - this.total
    if (file.matches.length > room) this.truncated = true
    const matches = file.matches.slice(0, room)
    if (!matches.length) return
    this.total += matches.length
    this.files.push({ path: file.path, matches })
    this.onFound?.({ path: file.path, matches })
  }

  finish(): Found {
    return { files: this.files.sort((a, b) => naturalCmp(a.path, b.path)), total: this.total, truncated: this.truncated }
  }
}

/** The matches of a line at `ranges` (offsets in it), each with the part of a long line around it. */
export function matchesOf(lineNumber: number, line: string, ranges: readonly (readonly [start: number, end: number])[]): Match[] {
  const text = line.replace(/[\r\n]+$/, '')
  return ranges.map(([start, end]) => {
    if (text.length <= MAX_LINE) return { line: lineNumber, start, end: Math.min(end, text.length), text }
    let from = Math.max(start - BEFORE, 0)
    let to = Math.min(from + MAX_LINE, text.length)
    // Never half a character.
    if (/[\udc00-\udfff]/.test(text[from] ?? '')) from--
    if (/[\udc00-\udfff]/.test(text[to] ?? '')) to--
    return { line: lineNumber, start: start - from, end: Math.min(end, to) - from, text: text.slice(from, to) }
  })
}
