/** What a rule reads: the screen text and what the terminal's program reported about itself. */
export interface Screen {
  /** The active lines, joined with `\n`. */
  text: string
  /** The window title (OSC 0 / 2). */
  title: string
  /** The last progress report (OSC 9;4), empty when there is none. */
  progress: string
}

/** Where a test looks: a part of the screen text, the window title or the progress report. */
export interface Place {
  /** As rules spell it: `screen`, `tail(12)`. */
  name: string
  cut(screen: ScreenLines): string
}

/** The largest line count a place may name. */
const MAX_LINES = 10_000

/**
 * A horizontal rule: a line made of `─` (blanks around it aside), or one that starts with at least three of them (a
 * rule with a label in it).
 */
export const isRule = (line: string): boolean => /^\s*(?:─{3}|─+\s*$)/.test(line)

/** A screen cut into lines once; every place is a slice of its text, so patterns see real line breaks. */
export class ScreenLines {
  readonly text: string
  private readonly lines: string[]
  /** Where each line starts in the text. */
  private readonly starts: number[] = []
  private ruleLines: number[] | null = null

  constructor(readonly screen: Screen) {
    this.text = screen.text
    this.lines = screen.text.split('\n')
    if (this.lines.at(-1) === '') this.lines.pop()
    let at = 0
    for (const line of this.lines) {
      this.starts.push(at)
      at += line.length + 1
    }
  }

  /** From the n-th non-empty line counted from the bottom to the end. */
  tail(n: number): string {
    let first = this.lines.length
    for (let i = this.lines.length - 1; i >= 0 && n > 0; i--) if (this.filled(i)) [first, n] = [i, n - 1]
    return this.from(first)
  }

  /** The last n lines, blank ones included. */
  rows(n: number): string {
    return this.from(Math.max(this.lines.length - n, 0))
  }

  /** From the top to the n-th non-empty line. */
  head(n: number): string {
    let end = 0
    for (let i = 0; i < this.lines.length && n > 0; i++) if (this.filled(i)) [end, n] = [i + 1, n - 1]
    return this.before(end)
  }

  /** Below the last horizontal rule. */
  footer(): string {
    const last = this.rules().at(-1)
    return last === undefined ? this.text : this.from(last + 1)
  }

  /** Inside the prompt box: between the second-to-last rule and the one after it. */
  box(): string {
    const [top, bottom] = this.rules().slice(-2)
    return top === undefined || bottom === undefined ? '' : this.text.slice(this.start(top + 1), this.start(bottom))
  }

  /** Everything above the prompt box. */
  aboveBox(): string {
    const top = this.rules().at(-2)
    return top === undefined ? this.text : this.before(top)
  }

  /** The last non-empty line above the prompt box. */
  lastAboveBox(): string {
    for (let i = (this.rules().at(-2) ?? this.lines.length) - 1; i >= 0; i--) if (this.filled(i)) return this.lines[i]!
    return ''
  }

  /** Below the last composer line (`›`). */
  afterPrompt(): string {
    const prompt = this.promptLine()
    return prompt < 0 ? this.text : this.from(prompt + 1)
  }

  /** Above the last composer line (`›`). */
  beforePrompt(): string {
    const prompt = this.promptLine()
    return prompt < 0 ? this.text : this.before(prompt)
  }

  private promptLine(): number {
    return this.lines.findLastIndex((l) => l === '›' || l.startsWith('› '))
  }

  private rules(): number[] {
    return (this.ruleLines ??= this.lines.flatMap((l, i) => (isRule(l) ? [i] : [])))
  }

  private filled(i: number): boolean {
    return this.lines[i]!.trim() !== ''
  }

  private start(line: number): number {
    return this.starts[line] ?? this.text.length
  }

  private from(line: number): string {
    return this.text.slice(this.start(line))
  }

  private before(line: number): string {
    return this.text.slice(0, this.start(line))
  }
}

const PLAIN: Record<string, (s: ScreenLines) => string> = {
  screen: (s) => s.text,
  title: (s) => s.screen.title,
  progress: (s) => s.screen.progress,
  footer: (s) => s.footer(),
  box: (s) => s.box(),
  above_box: (s) => s.aboveBox(),
  last_above_box: (s) => s.lastAboveBox(),
  after_prompt: (s) => s.afterPrompt(),
  before_prompt: (s) => s.beforePrompt(),
}

const COUNTED: Record<string, (s: ScreenLines, n: number) => string> = {
  tail: (s, n) => s.tail(n),
  rows: (s, n) => s.rows(n),
  head: (s, n) => s.head(n),
}

/** The place called `word`, with its line count when the rule gave one. */
export function place(word: string, count: number | null): Place {
  if (Object.hasOwn(PLAIN, word)) {
    if (count !== null) throw new Error(`${word} takes no line count`)
    return { name: word, cut: PLAIN[word]! }
  }
  if (!Object.hasOwn(COUNTED, word)) throw new Error(`unknown place \`${word}\``)
  if (count === null) throw new Error(`${word} needs a line count, as in ${word}(5)`)
  if (count < 1 || count > MAX_LINES) throw new Error(`${word}(${count}): the count must be 1 to ${MAX_LINES}`)
  return { name: `${word}(${count})`, cut: (s) => COUNTED[word]!(s, count) }
}

/** `tail(12)` and the like, as written in a rule's `in`. */
export function parsePlace(spec: string): Place {
  const parts = /^\s*(\w+)\s*(?:\(\s*(\d+)\s*\))?\s*$/.exec(spec)
  if (!parts) throw new Error(`bad place \`${spec.trim()}\``)
  return place(parts[1]!, parts[2] === undefined ? null : Number(parts[2]))
}
