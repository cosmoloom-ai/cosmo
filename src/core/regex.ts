/**
 * Patterns as ripgrep, screen rule files and `cosmo pane wait --regex` write them: `(?i)` anywhere, `\x{1F600}`, `(?P<name>…)`,
 * `[[:alpha:]]`, `\w`, `\d`, `\s` and `\b` that know every script, `.`, `^` and `$` that only treat `\n` as a line
 * end. They are translated to JavaScript's syntax.
 */

const WORD = '\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}'
const AFTER_WORD = `(?<=[${WORD}])`
const NOT_AFTER_WORD = `(?<![${WORD}])`
const BEFORE_WORD = `(?=[${WORD}])`
const NOT_BEFORE_WORD = `(?![${WORD}])`
const WORD_START = NOT_AFTER_WORD + BEFORE_WORD
const WORD_END = AFTER_WORD + NOT_BEFORE_WORD
const TEXT_START = '(?<![^])'
const TEXT_END = '(?![^])'

/** Letters after a backslash that mean the same inside and outside `[…]`. */
const CLASS_ESCAPES: Record<string, string> = {
  d: '\\p{Nd}',
  D: '\\P{Nd}',
  s: '\\p{White_Space}',
  S: '\\P{White_Space}',
  w: `[${WORD}]`,
  W: `[^${WORD}]`,
  a: '\\x07',
  f: '\\f',
  n: '\\n',
  r: '\\r',
  t: '\\t',
  v: '\\v',
}

const ANCHOR_ESCAPES: Record<string, string> = {
  A: TEXT_START,
  z: TEXT_END,
  b: `(?:${WORD_START}|${WORD_END})`,
  B: `(?:${AFTER_WORD}${BEFORE_WORD}|${NOT_AFTER_WORD}${NOT_BEFORE_WORD})`,
  '<': WORD_START,
  '>': WORD_END,
}

const WORD_EDGES: Record<string, string> = { start: WORD_START, end: WORD_END, 'start-half': NOT_AFTER_WORD, 'end-half': NOT_BEFORE_WORD }

const POSIX: Record<string, string> = {
  alnum: '0-9A-Za-z',
  alpha: 'A-Za-z',
  ascii: '\\x00-\\x7F',
  blank: '\\t\\x20',
  cntrl: '\\x00-\\x1F\\x7F',
  digit: '0-9',
  graph: '\\x21-\\x7E',
  lower: 'a-z',
  print: '\\x20-\\x7E',
  punct: '\\x21-\\x2F\\x3A-\\x40\\x5B-\\x60\\x7B-\\x7E',
  space: '\\t-\\r\\x20',
  upper: 'A-Z',
  word: '0-9A-Za-z_',
  xdigit: '0-9A-Fa-f',
}

/** A character that stands for itself, spelled so that it can never be syntax. */
const literal = (c: string): string => (/^[\x00-\x7f]$/.test(c) && !/\w/.test(c) ? `\\u{${c.codePointAt(0)!.toString(16)}}` : c)

/** `\p{greek}`, `\pL`, `\p{sc=Greek}`: JavaScript wants a script's name after `Script=`, and exact capitals. */
function property(name: string, negated: boolean): string {
  const [key, value] = name.replace(/^\^/, '').split(/[=:]/) as [string, string?]
  const wanted = value ?? key
  const capitals = wanted.toLowerCase().replace(/(^|[_ ])[a-z]/g, (c) => c.toUpperCase().replace(' ', '_'))
  const not = negated !== name.startsWith('^')
  for (const spelled of [wanted, capitals, `Script=${wanted}`, `Script=${capitals}`]) {
    const out = `\\${not ? 'P' : 'p'}{${spelled}}`
    try {
      new RegExp(out, 'v')
      return out
    } catch {
      // Not this spelling.
    }
  }
  throw new Error(`unknown Unicode property ${name}`)
}

interface Flags {
  i: boolean
  m: boolean
  s: boolean
  x: boolean
}

class Translator {
  private at = 0

  constructor(private readonly src: string) {}

  translate(): string {
    const out = this.group({ i: false, m: false, s: false, x: false })
    if (this.at < this.src.length) throw new Error('unopened group')
    return out
  }

  /** Takes `pattern` (sticky) when it comes next. */
  private take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at
    const found = pattern.exec(this.src)
    if (found) this.at = pattern.lastIndex
    return found
  }

  private next(): string {
    const c = String.fromCodePoint(this.src.codePointAt(this.at)!)
    this.at += c.length
    return c
  }

  /** Up to the end of the group (its `)` is left to the caller). Flags set inside end with it. */
  private group(flags: Flags): string {
    flags = { ...flags }
    let out = ''
    // `(?i)` holds until the group ends, across `|`: each branch gets the part after it wrapped anew.
    let wrap: string | null = null
    while (this.at < this.src.length && this.src[this.at] !== ')') {
      const set = this.take(/\(\?([a-zA-Z]*(?:-[a-zA-Z]+)?)\)/y)
      if (set) {
        if (wrap) out += ')'
        flags = withFlags(flags, set[1]!)
        wrap = flags.i ? '(?i:' : '(?-i:'
        out += wrap
      } else if (this.take(/\|/y)) out += wrap ? `)|${wrap}` : '|'
      else out += this.item(flags)
    }
    return wrap ? `${out})` : out
  }

  private item(flags: Flags): string {
    if (flags.x && this.take(/(?:\s+|#[^\n]*)/y)) return ''
    const opened = this.take(/\((?:\?(?:P?<([\p{Alphabetic}_][\w.]*)>|([a-zA-Z]*(?:-[a-zA-Z]+)?):)|(?!\?))/uy)
    if (opened) return this.subgroup(opened[1], opened[2], flags)
    const repeat = this.take(/\{\s*(\d*)\s*(,?)\s*(\d*)\s*\}/y)
    if (repeat?.[1] || repeat?.[3]) return `{${repeat[1] || 0}${repeat[2]}${repeat[3]}}`
    if (repeat) throw new Error('a repetition needs a count')
    const c = this.next()
    switch (c) {
      case '\\':
        return this.escape(false)
      case '[':
        return this.set()
      case '(':
        throw new Error('look-around and unknown group kinds are not supported')
      case '{':
        throw new Error('unclosed counted repetition')
      case '.':
        return flags.s ? '[^]' : '[^\\n]'
      case '^':
        return flags.m ? '(?<![^\\n])' : TEXT_START
      case '$':
        return flags.m ? '(?![^\\n])' : TEXT_END
      case '*':
      case '+':
      case '?':
        return c
      default:
        return literal(c)
    }
  }

  private subgroup(name: string | undefined, changes: string | undefined, outer: Flags): string {
    const flags = changes ? withFlags(outer, changes) : outer
    const open = name ? `(?<${name}>` : changes === undefined ? '(' : flags.i === outer.i ? '(?:' : flags.i ? '(?i:' : '(?-i:'
    const inner = this.group(flags)
    if (!this.take(/\)/y)) throw new Error('unclosed group')
    return `${open}${inner})`
  }

  /** What follows a backslash. */
  private escape(inClass: boolean): string {
    if (this.at >= this.src.length) throw new Error('nothing after the last backslash')
    const code = this.take(/(?:[xuU]\{([0-9a-fA-F]+)\}|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/y)
    if (code) return `\\u{${code.slice(1).find((hex) => hex)}}`
    const prop = this.take(/([pP])(?:\{([^}]+)\}|([A-Z]))/y)
    if (prop) return property(prop[2] ?? prop[3]!, prop[1] === 'P')
    const edge = inClass ? null : this.take(/b\{([a-z-]+)\}/y)
    if (edge) {
      const found = WORD_EDGES[edge[1]!]
      if (!found) throw new Error(`unknown word boundary ${edge[1]}`)
      return found
    }
    const c = this.next()
    const known = CLASS_ESCAPES[c] ?? (inClass ? undefined : ANCHOR_ESCAPES[c])
    if (known) return known
    if (/[\p{Alphabetic}\d]/u.test(c)) throw new Error(`unknown escape \\${c}`)
    return literal(c)
  }

  /** The rest of a `[…]`. JavaScript wants each side of `&&` and `--` to be a set of its own. */
  private set(): string {
    const negated = this.take(/\^/y) !== null
    let items = this.take(/\]/y) ? literal(']') : ''
    let left: string | null = null
    let op = ''
    const join = (): string => (left === null ? `[${items}]` : `[${left}${op}[${items}]]`)
    for (;;) {
      if (this.at >= this.src.length) throw new Error('unclosed character class')
      if (this.take(/\]/y)) return negated ? `[^${join()}]` : join()
      const operator = this.take(/&&|--|~~/y)
      if (operator) {
        if (operator[0] === '~~') throw new Error('~~ is not supported in a character class')
        left = join()
        op = operator[0]
        items = ''
      } else items += this.member()
    }
  }

  /** One member of a class: a nested class, a range or a character. */
  private member(): string {
    const posix = this.take(/\[:(\^?)([a-z]+):\]/y)
    if (posix) {
      const range = POSIX[posix[2]!]
      if (!range) throw new Error(`unknown character class ${posix[2]}`)
      return `[${posix[1]}${range}]`
    }
    if (this.take(/\[/y)) return this.set()
    const from = this.char()
    if (!this.take(/-(?![\]-])/y)) return from
    return `${from}-${this.char()}`
  }

  private char(): string {
    return this.take(/\\/y) ? this.escape(true) : literal(this.next())
  }
}

function withFlags(flags: Flags, changes: string): Flags {
  const out = { ...flags }
  const [on, off = ''] = changes.split('-')
  for (const [letters, value] of [
    [on!, true],
    [off, false],
  ] as const) {
    for (const f of letters) {
      if (f in out) out[f as keyof Flags] = value
      // Patterns always know Unicode.
      else if (f !== 'u' || !value) throw new Error(`the flag ${f} is not supported`)
    }
  }
  return out
}

export interface RegexOptions {
  ignoreCase?: boolean
  /** `^` and `$` match at every line. */
  multiLine?: boolean
  global?: boolean
}

/** Compile `source`; throws an `Error` that says what is wrong with it. */
export function compileRegex(source: string, options: RegexOptions = {}): RegExp {
  const flags = `v${options.ignoreCase ? 'i' : ''}${options.global ? 'g' : ''}`
  try {
    return new RegExp(new Translator(options.multiLine ? `(?m)${source}` : source).translate(), flags)
  } catch (e) {
    const why = (e as Error).message.replace(/^Invalid regular expression: .*: /s, '')
    throw new Error(`bad pattern /${source}/: ${why}`)
  }
}

/** The pattern that matches exactly `text`. */
export const escapeRegex = (text: string): string => text.replace(/[^\p{Alphabetic}\p{N}_\s]/gu, '\\$&')

/** `source` between word edges: it neither starts nor ends in the middle of a word. */
export const wholeWord = (source: string): string => `\\b{start-half}(?:${source})\\b{end-half}`
