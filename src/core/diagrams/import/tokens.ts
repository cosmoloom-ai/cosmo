import { Slices } from '../../util/slices'

/** Tokens from the first index up to, not including, the second. */
export type Span = readonly [from: number, to: number]

/** Letters of names in a language that is not only ASCII. */
export const NAME = /[A-Za-z_\u00c0-\uffff][\w$\u00c0-\uffff]*/

/** The rule `Tokens.read` cuts a text with: what `skip` matches is left out, any character nothing matches is a token itself. */
export function lexer(skip: readonly RegExp[], tokens: readonly RegExp[]): RegExp {
  const either = (rules: readonly RegExp[]): string => rules.map((r) => r.source).join('|')
  return new RegExp(`(?:${either(skip)})|(${either(tokens)}|[^])`, 'y')
}

const CLOSER_OF: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

/** The tokens of a source text, with the brackets among them already paired, so that parsing never scans twice. */
export class Tokens {
  private texts: string[] = []
  private starts: number[] = []
  /** Opening bracket → its closing one. */
  private pairs = new Map<number, number>()
  private open: Record<string, number[]> = { ')': [], ']': [], '}': [] }

  private constructor() {}

  static async read(text: string, rule: RegExp): Promise<Tokens> {
    const tokens = new Tokens()
    const slices = new Slices()
    // Its own copy: the place it is at must not be shared with another text read meanwhile.
    const next = new RegExp(rule)
    for (let m = next.exec(text), n = 1; m; m = next.exec(text), n++) {
      if (m[1] !== undefined) tokens.add(m[1], m.index)
      if (n % 1024 === 0 && slices.over()) await slices.pause()
    }
    return tokens
  }

  private add(token: string, start: number): void {
    const at = this.texts.push(token) - 1
    this.starts.push(start)
    if (token.length > 1) return
    if (token in CLOSER_OF) this.open[CLOSER_OF[token]!]!.push(at)
    else if (token in this.open) {
      const from = this.open[token]!.pop()
      if (from !== undefined) this.pairs.set(from, at)
    }
  }

  get length(): number {
    return this.texts.length
  }

  /** The token at `i`, empty past the end. */
  at(i: number): string {
    return this.texts[i] ?? ''
  }

  /** Where in the text the token at `i` starts. */
  offset(i: number): number {
    return this.starts[i] ?? 0
  }

  /** The index of the bracket that closes the one at `i`, if it is closed before `to`. */
  closing(i: number, to = this.length): number | null {
    const at = this.pairs.get(i)
    return at !== undefined && at < to ? at : null
  }

  /** What is between the bracket at `i` and the one that closes it. */
  inside(i: number, to = this.length): Span | null {
    const close = this.closing(i, to)
    return close === null ? null : [i + 1, close]
  }

  /** The first token `what` outside brackets, else null. */
  find(what: string, from: number, to = this.length): number | null {
    for (let i = from; i < to; i++) {
      if (this.texts[i] === what) return i
      i = this.closing(i, to) ?? i
    }
    return null
  }

  /** The parts between `separator` tokens outside brackets; empty ones are left out. */
  split(separator: string, [from, to]: Span): Span[] {
    const parts: Span[] = []
    for (let start = from; start < to; ) {
      const end = this.find(separator, start, to) ?? to
      if (end > start) parts.push([start, end])
      start = end + 1
    }
    return parts
  }

  /** The tokens of a span as text, a space where there was one (or a comment). */
  text([from, to]: Span): string {
    let out = ''
    for (let i = from; i < to; i++) {
      if (i > from && this.offset(i) > this.offset(i - 1) + this.at(i - 1).length) out += ' '
      out += this.at(i)
    }
    return out
  }
}
