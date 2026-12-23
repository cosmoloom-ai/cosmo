import { isDeepStrictEqual } from 'node:util'
import { parse } from 'smol-toml'

/**
 * Small edits of a TOML file that belongs to someone else (Codex's `config.toml`): only the lines of the entry change, every other
 * byte (comments, order, spacing, line endings) stays. Each edit is checked by reading the result back.
 */

type Path = string[]
type Table = Record<string, unknown>
type Range = [start: number, end: number]

// ---- where things are ----------------------------------------------------------

/** `key = value`, from the key to the end of the value. */
interface Entry {
  /** The key's absolute path. */
  path: Path
  start: number
  valueStart: number
  end: number
  /** The entries of an inline table. */
  inner: Entry[] | null
}

/** A `[table]`, or the part above the first one, with the entries written under it. */
interface Section {
  path: Path
  start: number
  headerEnd: number
  entries: Entry[]
}

const STRING = String.raw`"""(?:\\[\s\S]|[^\\])*?""""{0,2}|'''[\s\S]*?''''{0,2}|"(?:\\.|[^"\\])*"|'[^']*'`
const TRIVIA = /(?:\s|#[^\n]*)*/y
const KEY_PART = new RegExp(`${STRING}|[A-Za-z0-9_-]+`, 'y')
/** A string, a number, a boolean or a date (which may have a space before its time). */
const SCALAR = new RegExp(`${STRING}|[^\\s,#\\]}]+(?: \\d\\d:[^\\s,#\\]}]+)?`, 'y')

/** Notes where things are in text already known to be valid TOML. */
class Scanner {
  private at = 0
  constructor(private readonly text: string) {}

  sections(): Section[] {
    const sections: Section[] = [{ path: [], start: 0, headerEnd: 0, entries: [] }]
    for (this.match(TRIVIA); this.at < this.text.length; this.match(TRIVIA)) {
      if (this.text[this.at] === '[') sections.push(this.header())
      else sections.at(-1)!.entries.push(this.entry(sections.at(-1)!.path))
    }
    return sections
  }

  private header(): Section {
    const start = this.at
    const brackets = this.text[start + 1] === '[' ? 2 : 1
    this.at += brackets
    const path = this.key()
    this.at += brackets
    return { path, start, headerEnd: this.at, entries: [] }
  }

  private entry(table: Path): Entry {
    const start = this.at
    const path = [...table, ...this.key()]
    this.at++
    this.match(TRIVIA)
    const valueStart = this.at
    const inner = this.value(path)
    return { path, start, valueStart, end: this.at, inner }
  }

  /** A dotted key and the space around it. */
  private key(): Path {
    const path: Path = []
    do {
      if (path.length) this.at++
      this.match(TRIVIA)
      const part = this.match(KEY_PART)
      path.push(/^["']/.test(part) ? (parse(`k = ${part}`).k as string) : part)
      this.match(TRIVIA)
    } while (this.text[this.at] === '.')
    return path
  }

  private value(path: Path): Entry[] | null {
    const open = this.text[this.at]
    if (open !== '[' && open !== '{') {
      this.match(SCALAR)
      return null
    }
    const inner: Entry[] = []
    this.at++
    for (this.match(TRIVIA); this.text[this.at] !== (open === '[' ? ']' : '}'); this.match(TRIVIA)) {
      if (this.text[this.at] === ',') this.at++
      else if (open === '{') inner.push(this.entry(path))
      else this.value(path)
    }
    this.at++
    return open === '{' ? inner : null
  }

  private match(pattern: RegExp): string {
    pattern.lastIndex = this.at
    const found = pattern.exec(this.text)?.[0] ?? ''
    this.at += found.length
    return found
  }
}

const isWithin = (path: Path, table: Path): boolean => table.length <= path.length && table.every((part, i) => part === path[i])

const lineStart = (text: string, i: number): number => text.lastIndexOf('\n', i - 1) + 1
const lineEnd = (text: string, i: number): number => text.indexOf('\n', i) + 1 || text.length

/** The start of the comment lines directly above the line at `i`. */
function withCommentsAbove(text: string, i: number): number {
  let start = lineStart(text, i)
  while (start > 0) {
    const above = lineStart(text, start - 1)
    if (!/^[ \t]*#/.test(text.slice(above, start))) break
    start = above
  }
  return start
}

// ---- reading back --------------------------------------------------------------

const read = (text: string): Table => parse(text, { integersAsBigInt: 'asNeeded' })
const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date)

/** Without the tables that hold nothing: an edit may or may not leave them written out. */
function withoutEmpty(v: unknown): unknown {
  if (!isTable(v)) return v
  const kept = Object.entries(v).map(([key, value]) => [key, withoutEmpty(value)] as const)
  return Object.fromEntries(kept.filter(([, value]) => !isTable(value) || Object.keys(value).length > 0))
}

function checked(edited: string, expected: Table): string {
  if (!isDeepStrictEqual(withoutEmpty(read(edited)), withoutEmpty(expected))) throw new Error('this TOML file is written in a way Cosmo cannot edit')
  return edited
}

// ---- writing -------------------------------------------------------------------

/** A string as TOML writes it. */
export const tomlString = (value: string): string => JSON.stringify(value).replaceAll('\x7f', '\\u007F')

/** A key as TOML writes it. */
export const tomlKey = (part: string): string => (/^[A-Za-z0-9_-]+$/.test(part) ? part : tomlString(part))

const dottedKey = (path: Path): string => path.map(tomlKey).join('.')

/** `text` without the table or value at `path`; `null` when it has none. */
export function removeKey(text: string, path: Path): string | null {
  const expected = read(text)
  const parent = path.slice(0, -1).reduce<unknown>((table, part) => (isTable(table) ? table[part] : undefined), expected)
  const name = path.at(-1)
  if (name === undefined || !isTable(parent) || !Object.hasOwn(parent, name)) return null
  delete parent[name]

  const sections = new Scanner(text).sections()
  const cuts = sections.flatMap((section, i): Range[] => {
    if (!isWithin(section.path, path)) return entryCuts(text, section.entries, path, false)
    const next = sections[i + 1]
    // Comments at the very top are about the file, not about its first table.
    return [[withCommentsAbove(text, section.start) || section.start, next ? withCommentsAbove(text, next.start) : text.length]]
  })
  let edited = ''
  let from = 0
  for (const [start, end] of cuts) {
    if (start > from) edited += text.slice(from, start)
    from = Math.max(from, end)
  }
  edited = from === text.length ? edited.replace(/(\r?\n)\s*$/, '$1') : edited + text.slice(from)
  return checked(edited, expected)
}

/** What to cut so that `path` leaves `entries`: whole lines, or in an inline table the entry with its comma. */
function entryCuts(text: string, entries: Entry[], path: Path, inline: boolean): Range[] {
  return entries.flatMap((entry, i): Range[] => {
    if (!isWithin(entry.path, path)) return entry.inner && isWithin(path, entry.path) ? entryCuts(text, entry.inner, path, true) : []
    if (!inline) return [[lineStart(text, entry.start), lineEnd(text, entry.end)]]
    const next = entries[i + 1]
    return [next ? [entry.start, next.start] : [entries[i - 1]?.end ?? entry.start, entry.end]]
  })
}

/** `text` with the string `value` at `path`; the same text when it is there already. */
export function setString(text: string, path: Path, value: string): string {
  const expected = read(text)
  const parent = path.slice(0, -1).reduce((table, part) => {
    if (!Object.hasOwn(table, part)) table[part] = {}
    const next = table[part]
    if (!isTable(next)) throw new Error(`${part} is not a table`)
    return next
  }, expected)
  const name = path.at(-1)!
  if (parent[name] === value) return text
  parent[name] = value

  const sections = new Scanner(text).sections()
  const holder = innermost(sections.flatMap((s) => s.entries), path)
  const edited = holder ? withInline(text, holder, path, tomlString(value)) : withLine(text, sections, path, tomlString(value))
  return checked(edited, expected)
}

/** The entry at `path`, or the smallest inline table that would hold it. */
function innermost(entries: Entry[], path: Path): Entry | null {
  const holder = entries.find((e) => isWithin(path, e.path))
  return holder ? (innermost(holder.inner ?? [], path) ?? holder) : null
}

function withInline(text: string, holder: Entry, path: Path, value: string): string {
  const [first, ...rest] = path.slice(holder.path.length).map(tomlKey)
  if (first === undefined) return text.slice(0, holder.valueStart) + value + text.slice(holder.end)
  const item = `${first} = ${rest.reduceRight((inner, key) => `{ ${key} = ${inner} }`, value)}`
  const last = holder.inner?.at(-1)
  return last ? `${text.slice(0, last.end)}, ${item}${text.slice(last.end)}` : `${text.slice(0, holder.valueStart)}{ ${item} }${text.slice(holder.end)}`
}

function withLine(text: string, sections: Section[], path: Path, value: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const parent = path.slice(0, -1)
  const lineAfter = (i: number, table: Path) => {
    const end = lineEnd(text, i)
    const line = `${dottedKey(path.slice(table.length))} = ${value}${eol}`
    return text.slice(0, end) + (text[end - 1] === '\n' ? '' : eol) + line + text.slice(end)
  }
  const own = sections.find((s) => isDeepStrictEqual(s.path, parent))
  if (own?.entries.length) return lineAfter(own.entries.at(-1)!.end, own.path)
  if (own?.path.length) return lineAfter(own.headerEnd, own.path)
  if (own) return `${dottedKey(path)} = ${value}${eol}${text}`
  // The table may be written as dotted keys in the one around it.
  for (const section of sections.filter((s) => isWithin(parent, s.path))) {
    const sibling = section.entries.findLast((e) => isWithin(e.path, parent))
    if (sibling) return lineAfter(sibling.end, section.path)
  }
  const gap = text === '' ? '' : text.endsWith('\n') ? eol : eol + eol
  return `${text}${gap}[${dottedKey(parent)}]${eol}${tomlKey(path.at(-1)!)} = ${value}${eol}`
}
