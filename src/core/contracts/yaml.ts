/** YAML as agents write it: large files are read piece by piece with pauses, usual mistakes are repaired. */

import YAML from 'yaml'
import { Slices } from '../util/slices'

export interface Read {
  /** Every scalar is text, so that `1.0`, `null` in a list of types and a `200:` stay as they are written. */
  value: unknown
  /** Numbers of the lines, from 1, that were no valid YAML before a repair. */
  repaired: number[]
}

/** What is parsed in one go, in characters: some milliseconds of work. */
const PIECE = 16_000

const MARK = /^(---|\.\.\.)(\s|$)/
const ANCHOR = /[:\-[{,]\s+&[\w-]+/
/** A key without a value on its line. */
const BARE_KEY = /^\s*(?:[^\s'"#][^#]*?|'[^']*'|"[^"]*")\s*:\s*(?:#.*)?$/

/** Reads the first document of `text`; throws with the line of what is wrong. */
export async function readYaml(text: string): Promise<Read> {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n?|\n/)
  const mark = lines.findIndex((line) => line.trim() !== '' && !/^[#%]/.test(line))
  const from = mark >= 0 && MARK.test(lines[mark]!) ? mark + 1 : 0
  const end = lines.findIndex((line, i) => i >= from && MARK.test(line))
  const file = new Pieces(lines, ANCHOR.test(text))
  return { value: await file.block(from, end < 0 ? lines.length : end), repaired: file.repaired }
}

class Pieces {
  readonly repaired: number[] = []
  private readonly slices = new Slices()

  constructor(
    private readonly lines: string[],
    /** An alias may stand far from its anchor: nothing is taken apart. */
    private readonly whole: boolean
  ) {}

  /** The value in the lines `from`…`to`. */
  async block(from: number, to: number): Promise<unknown> {
    const starts = this.whole || this.size(from, to) <= PIECE ? [] : this.entries(from, to)
    if (starts.length < 2 && !(starts.length && BARE_KEY.test(this.lines[starts[0]!]!))) return this.parse(from, to)
    const out: Record<string, unknown> = {}
    for (let i = 0; i < starts.length; ) {
      const start = starts[i]!
      const endOf = (n: number): number => starts[n + 1] ?? to
      let end = endOf(i++)
      let part: unknown
      if (this.size(start, end) > PIECE && BARE_KEY.test(this.lines[start]!)) {
        const [key] = Object.keys(this.parse(start, start + 1) as object)
        part = { [key!]: await this.block(start + 1, end) }
      } else {
        while (i < starts.length && this.size(start, endOf(i)) <= PIECE) end = endOf(i++)
        part = this.parse(start, end)
      }
      for (const [key, value] of Object.entries(part as object)) {
        if (Object.hasOwn(out, key)) throw invalid(`the key ${key} is there twice`, start)
        Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true })
      }
      if (this.slices.over()) await this.slices.pause()
    }
    return out
  }

  /** The lines where the entries of the mapping in `from`…`to` start; none when it is something else. */
  private entries(from: number, to: number): number[] {
    const starts: number[] = []
    let depth = -1
    for (let i = from; i < to; i++) {
      const line = this.lines[i]!
      const indent = line.search(/\S/)
      if (indent < 0 || line[indent] === '#' || (depth >= 0 && indent > depth)) continue
      if (depth < 0) depth = indent
      if (indent < depth || (!starts.length && /[-[{|>]/.test(line[indent]!))) return []
      // A list may stand as far left as its key.
      if (!/[-\]}]/.test(line[indent]!)) starts.push(i)
    }
    return starts
  }

  private size(from: number, to: number): number {
    let size = 0
    for (let i = from; i < to && size <= PIECE; i++) size += this.lines[i]!.length + 1
    return size
  }

  private parse(from: number, to: number): unknown {
    const lines = this.lines.slice(from, to)
    let { value, error } = parsePiece(lines, from)
    if (!error) return value
    const repaired: number[] = []
    for (const i of textLines(lines, error.line - from - 1)) {
      const line = quoteTexts(lines[i]!)
      if (line === lines[i]) continue
      lines[i] = line
      repaired.push(from + i + 1)
    }
    if (repaired.length) ({ value, error } = parsePiece(lines, from))
    if (error) throw invalid(error.message, error.line - 1)
    this.repaired.push(...repaired)
    return value
  }
}

const invalid = (message: string, index: number): Error => new Error(`not valid YAML: ${message} (line ${index + 1})`)

function parsePiece(lines: string[], from: number): { value?: unknown; error?: { message: string; line: number } } {
  const text = lines.join('\n')
  const doc = YAML.parseDocument(text, { schema: 'failsafe', merge: true, prettyErrors: false, logLevel: 'silent' })
  if (!doc.errors.length) {
    try {
      return { value: doc.toJS() }
    } catch (e) {
      return { error: { message: (e as Error).message, line: from + 1 } }
    }
  }
  const first = doc.errors.reduce((a, b) => (b.pos[0] < a.pos[0] ? b : a))
  return { error: { message: first.message, line: from + text.slice(0, first.pos[0]).split('\n').length } }
}

// ---- repair ------------------------------------------------------------------

/** The lines from `from` on that are not inside a `|` or `>` text. */
function* textLines(lines: string[], from: number): Generator<number> {
  let text = -1
  for (let i = Math.max(0, from); i < lines.length; i++) {
    const indent = lines[i]!.search(/\S/)
    if (indent < 0 || (text >= 0 && indent > text)) continue
    text = /(^|\s)[|>][-+\d]*\s*(#.*)?$/.test(lines[i]!) ? indent : -1
    yield i
  }
}

const KEY = `(?:[\\w$.-]+|'[^']*'|"[^"]*"):`
/** Up to a plain value in an inline mapping. */
const INLINE = new RegExp(`[{,]\\s*${KEY}\\s+(?=[^\\s'"[\\]{},&*!|>#])`, 'g')
/** What stands after a value there: the end of the mappings around it, or the next key. */
const AFTER = new RegExp(`^\\s*(?:[}\\]][\\s}\\]]*(?:[,#].*)?$|,\\s*${KEY}(?:\\s|$))`)
/** A key of free text on a line of its own, and the text. */
const FREE_TEXT = /^(\s*(?:-\s+)*(?:description|summary|title|example|name):\s+)([^\s'"|>#].*?)(\s+#.*|\s*)$/

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`

/** Puts quotes around the free text of a line that YAML reads as something else: `{ description: GET /a/{id} }`, `summary: Note: …`. */
function quoteTexts(line: string): string {
  if (line.length > 5000) return line
  const text = FREE_TEXT.exec(line)
  if (text) {
    const [, before, value, after] = text as unknown as [string, string, string, string]
    // `name: { type: string }` is a property with that name, and no text; it may go on in the next line.
    const inside = /^[{[]/.test(value) ? quoteInline(value) : null
    if (inside !== null && (/^[{[](.*,)?$/.test(value) || !parsePiece([inside], 0).error)) return before + inside + after
    if (inside !== null || /:(\s|$)|^[`@%*&!]/.test(value)) return before + quoted(value) + after
  }
  return quoteInline(line)
}

/** The same for the values inside inline mappings. */
function quoteInline(line: string): string {
  let out = ''
  let at = 0
  INLINE.lastIndex = 0
  while (INLINE.exec(line)) {
    const start = INLINE.lastIndex
    const end = endOfValue(line, start)
    if (/[{}[\]]|:(\s|$)|\s#/.test(line.slice(start, end))) {
      out += line.slice(at, start) + quoted(line.slice(start, end))
      at = end
    }
    INLINE.lastIndex = end
  }
  return out + line.slice(at)
}

function endOfValue(line: string, start: number): number {
  let open = 0
  for (let i = start; i < line.length; i++) {
    const c = line[i]!
    if (c === '{' || c === '[') open++
    else if (open && (c === '}' || c === ']')) open--
    else if (!open && /[\s,}\]]/.test(c) && AFTER.test(line.slice(i))) return i
  }
  return line.length
}
