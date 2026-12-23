import { compileRegex } from '../regex'
import type { Vt } from '../vt'
import { invalid } from './errors'

/**
 * What part of a terminal a read returns: the screen as drawn, the last rows of history and screen, the same rows with
 * soft wraps joined (for logs), or the text the screen rules read.
 */
export type ReadSource = 'visible' | 'recent' | 'recent-unwrapped' | 'detection'

const SOURCES: ReadSource[] = ['visible', 'recent', 'recent-unwrapped', 'detection']

export const ReadSource = {
  /** A source by name; none: `recent`. */
  parse(name: unknown): ReadSource {
    if (typeof name !== 'string') return 'recent'
    const source = SOURCES.find((s) => s === name.replace('_', '-'))
    if (!source) throw invalid(`unknown source \`${name}\`: visible, recent, recent-unwrapped or detection`)
    return source
  }
}

/** Rows a recent read covers by default. */
export const RECENT_ROWS = 80

/** A read's text and whether rows above it were left out. */
export interface ReadText {
  text: string
  truncated: boolean
}

/** The last `n` lines of `text` (all of it without `n`). */
export function lastLines(text: string, n: number | null): ReadText {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  if (n === null || n >= lines.length) return { text, truncated: false }
  return { text: lines.slice(lines.length - n).join('\n'), truncated: true }
}

/** Read a terminal. A full-screen program (alternate screen) has no history, so every source reads its screen. */
export function read(vt: Vt, source: ReadSource, lines: number | null, ansi: boolean): ReadText {
  const rows = vt.size()[1]
  const total = Math.max(vt.screenRows(), 1)
  const top = Math.max(total - rows, 0)
  if (source === 'visible' || source === 'detection') {
    const text = ansi && source === 'visible' ? vt.rowsText(top, total - 1, true, false) : vt.activeLines().join('\n')
    return lastLines(text.trimEnd(), lines)
  }
  // Counted up from the last row in use (the cursor's, or the last with text), not from the blank rows under short output.
  const lastUsed = top + Math.max(vt.activeLines().length, 1) - 1
  const bottom = Math.min(Math.max(vt.cursorScreen()?.[1] ?? 0, lastUsed), total - 1)
  const first = Math.max(bottom + 1 - Math.max(lines ?? RECENT_ROWS, 1), 0)
  return { text: vt.rowsText(first, bottom, ansi, source === 'recent-unwrapped'), truncated: first > 0 }
}

/** What `pane.wait` looks for, one line at a time. */
export class Matcher {
  private constructor(private readonly matches: (line: string) => boolean) {}

  /** From `text` or `regex` in a request. */
  static fromParams(params: { text?: unknown; regex?: unknown }): Matcher {
    const { text, regex } = params
    const [hasText, hasRegex] = [text, regex].map((v) => typeof v === 'string' && v !== '')
    if (hasText === hasRegex) throw invalid('give one of `text` or `regex`')
    if (hasText) return new Matcher((line) => line.includes(text as string))
    try {
      const pattern = compileRegex(regex as string)
      return new Matcher((line) => pattern.test(line))
    } catch (e) {
      throw invalid((e as Error).message)
    }
  }

  /** The first line of `text` that matches. */
  find(text: string): string | null {
    return text.split(/\r?\n/).find(this.matches) ?? null
  }
}
