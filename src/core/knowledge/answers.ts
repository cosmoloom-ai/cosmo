import type { CodeIndex, CodeSymbol, FileView } from './code'
import { isTest, subjectOf, termsOf } from './code'
import { partsOf } from './code/extract'
import type { CheckRun, Memory, Note, NoteKind } from './memory'

/** What a piece of work is about, for the one who gets it. */
export interface PacketRequest {
  task: string
  /** What the session that hands it over ran and opened: names of files in there count. The newest last. */
  seen: string[]
  /** Files changed and not committed yet where the work begins. */
  changed: string[]
  commit: string | null
}

/** Characters: about 1,500 tokens for a packet, a little less for an answer. */
const PACKET_CHARS = 6000
const ANSWER_CHARS = 5000
/** Files of a packet that are shown with what is in them, and those that are only named. */
const SHOWN = 6
const NAMED = 8
/** Symbols of one file; of a longer file, those that have to do with the work. */
const MOST_LINES = 28
const LISTED = 6

/** `foo_bar`, `fooBar`, `Foo`, `foo()`, `` `foo` ``: a name in the code and not a word of the sentence. */
const NAMES = /`([^`\n]{2,80})`|\b([A-Za-z_$][\w$]*(?:[a-z\d][A-Z]|_)[\w$]*|[A-Z][a-z\d]+[A-Z][\w$]*)\b|\b([A-Za-z_$][\w$]{2,})(?=\()/g
const PATHS = /[\w@~.\-/[\]()\\]*[\w\])]\.[A-Za-z]\w{0,9}\b/g

/** Names of code in a text. */
export const namesIn = (text: string): string[] => [
  ...new Set(Array.from(text.matchAll(NAMES), ([, quoted, plain, called]) => quoted ?? plain ?? called!).flatMap((name) => (/^[\w$.#:]+(\(\))?$/.test(name) ? [name.replace(/\(\)$/, '').split(/[.#]|::/).at(-1)!] : [])).filter((name) => name.length > 1))
]

/** What looks like the path or the name of a file in a text. */
export const pathsIn = (text: string): string[] => [...new Set(Array.from(text.matchAll(PATHS), ([path]) => path.replace(/^[(['"]+/, '')))]

/** The files a piece of work is about, the most important first. No model is asked: names, words and what was looked at decide. */
function filesFor(index: CodeIndex, { task, seen, changed }: PacketRequest): string[] {
  const score = new Map<string, number>()
  const add = (file: string, points: number): void => void score.set(file, (score.get(file) ?? 0) + points)

  for (const file of index.named(pathsIn(task))) add(file, 100)
  for (const name of namesIn(task)) {
    const homes = new Set(index.symbols([name], 12).filter((hit) => hit.name === name && hit.kind !== 'heading').map((hit) => hit.path))
    // A name that is everywhere says nothing about where.
    if (homes.size <= 3) for (const file of homes) add(file, 40)
  }
  const near = index.relevant(task, 24)
  const best = near[0]?.score ?? 1
  const terms = new Set(termsOf(task))
  for (const { path, score: points } of near) add(path, (points / best) ** 2 * 30 + (terms.has(subjectOf(path)) ? 15 : 0))
  // What the one that asks looked at or changed counts only for files that have to do with the work at all.
  const looked = new Set([...index.named(changed), ...index.named(pathsIn(seen.join('\n')))])
  for (const file of looked) if (score.has(file)) add(file, 15)
  for (const [file, points] of score) if (isTest(file) || /\.mdx?$/.test(file)) score.set(file, points < 100 ? points * 0.4 : points)

  const ranked = [...score].sort((a, b) => b[1] - a[1])
  const least = Math.max(10, (ranked[0]?.[1] ?? 0) * 0.12)
  return ranked.filter(([, points]) => points >= least).map(([file]) => file)
}

/**
 * What the next agent would otherwise look for first: the files its work is about with what is in them, their tests, what was decided. Null
 * when the index has nothing to say. It is told as a start, not as the truth: what it changes it reads itself.
 */
export function packet(index: CodeIndex, memory: Memory, request: PacketRequest): string | null {
  const files = filesFor(index, request)
  const notes = notesAbout(index, memory, request.task, 3)
  if (files.length === 0 && notes.length === 0) return null
  const out = new Budget(PACKET_CHARS)
  out.add(`Where to begin, from Cosmo's index of the project as it is now${request.commit ? ` (${request.commit.slice(0, 9)}${request.changed.length > 0 ? ' and uncommitted changes' : ''})` : ''}. Lines are exact, so read just the parts you need; look further when something is missing.`)
  const terms = new Set(termsOf(request.task))
  for (const file of files.slice(0, SHOWN)) {
    const view = index.file(file)
    if (view) out.add(outline(view, terms))
  }
  const more = files.slice(SHOWN, SHOWN + NAMED)
  if (more.length > 0) out.add(`Maybe also: ${more.join(', ')}`)
  if (request.changed.length > 0) out.add(`Changed and not committed: ${listed(request.changed, 12)}`)
  out.add(checksOf(index, memory))
  for (const note of notes) out.add(note)
  return `<project_context>\n${out.text()}\n</project_context>`
}

/** The answer to a question about the project: a path, a name, or words. */
export function lookUp(index: CodeIndex, memory: Memory, query: string): string {
  const out = new Budget(ANSWER_CHARS)
  const terms = new Set(termsOf(query))
  const files = index.named([query.trim(), ...pathsIn(query)]).slice(0, 4)
  for (const file of files) out.add(outline(index.file(file)!, terms, files.length === 1 ? 120 : MOST_LINES))

  if (/\b(?:tests?|checks?|lint|build|types?|typecheck|fail\w*|errors?)\b/i.test(query)) out.add(checksOf(index, memory))
  const words = query.trim().split(/[\s,]+/)
  const names = files.length > 0 ? namesIn(query) : [...new Set([...namesIn(query), ...(words.length <= 3 ? words : [])])]
  const symbols = names.length > 0 ? index.symbols(names, 14).filter((hit) => !files.includes(hit.path)) : []
  if (symbols.length > 0) {
    out.add(symbols.map((hit) => `${hit.path}:${place(hit)} ${owned(hit)}`).join('\n'))
    const homes = [...new Set(symbols.map((hit) => hit.path))]
    if (homes.length <= 2) for (const home of homes) out.add(relations(index.file(home)!))
  }
  if (files.length === 0 && (symbols.length === 0 || words.length > 3)) {
    const near = index.relevant(query, 8).map(({ path }) => index.file(path)!)
    for (const view of near) out.add(outline(view, terms, 6))
  }
  for (const note of notesAbout(index, memory, query, 4)) out.add(note)
  return out.text() || 'Nothing found: search the files instead.'
}

/** A file with what is in it. Of a long one only what has to do with `terms`, then what stands at the top. */
function outline(view: FileView, terms: ReadonlySet<string>, most = MOST_LINES): string {
  const matters = (symbol: CodeSymbol): boolean => partsOf(symbol.name).some((part) => terms.has(part))
  let shown = view.symbols
  if (shown.length > most) {
    const chosen = new Set(shown.filter(matters).slice(0, most))
    for (const first of [(symbol: CodeSymbol) => !symbol.parent && symbol.kind !== 'const', () => true]) for (const symbol of shown) if (chosen.size < most && first(symbol)) chosen.add(symbol)
    shown = shown.filter((symbol) => chosen.has(symbol))
  }
  const left = view.symbols.length - shown.length
  return [`${view.path} (${view.lines} lines)`, ...shown.map((symbol) => `  ${place(symbol)} ${owned(symbol)}`), ...(left > 0 ? [`  … ${left} more`] : []), ...[relations(view, false)].filter(Boolean)].join('\n')
}

function relations({ path, used_by: usedBy, tests }: FileView, withPath = true): string {
  const parts = [usedBy.length > 0 ? `used by ${listed(usedBy, LISTED)}` : '', tests.length > 0 ? `tests: ${listed(tests, 3)}` : ''].filter(Boolean)
  return parts.length === 0 ? '' : `${withPath ? `${path} ` : '  '}${parts.join('; ')}`
}

const place = ({ line, end }: CodeSymbol): string => (end > line ? `${line}-${end}` : `${line}`)
const owned = ({ parent, signature }: CodeSymbol): string => (parent && !signature.startsWith(parent) ? `${parent}: ${signature}` : signature)
const listed = (names: readonly string[], most: number): string => names.slice(0, most).join(', ') + (names.length > most ? ` and ${names.length - most} more` : '')

const NOTE_CHARS = 500

function notesAbout(index: CodeIndex, memory: Memory, text: string, limit: number): string[] {
  return memory.about(text, limit).map((note) => told(note, index.hashes(note.files)))
}

/** A note, and whether its files are still as they were then. */
function told(note: Note, now: readonly (string | null)[]): string {
  const moved = note.files.filter((_, i) => now[i] !== note.hashes[i])
  const text = cut(note.text, NOTE_CHARS)
  const about = [note.files.length > 0 ? `files: ${listed(note.files, LISTED)}` : '', moved.length > 0 ? `changed since, so check: ${listed(moved, LISTED)}` : ''].filter(Boolean).join('; ')
  return `${TOLD[note.kind] ?? 'Done earlier'}: ${note.title}${text && text !== note.title ? `\n  ${text.replace(/\n+/g, '\n  ')}` : ''}${about ? `\n  (${about})` : ''}`
}

const TOLD: Record<NoteKind, string> = { decision: 'Decided', handoff: 'Done earlier', solved: 'Went wrong earlier, until these files were changed' }

/** Checks that are told, and characters of what went wrong in each. */
const CHECKS = 3
const FAILURE_CHARS = 400

/** How the project is checked, and what came of it here the last time: nobody has to find that out or run it just to see. */
function checksOf(index: CodeIndex, memory: Memory): string {
  const checks = memory.checks(index.root, CHECKS)
  return checks.length === 0 ? '' : ['How it is checked:', ...checks.map((check) => `  ${toldCheck(index, check)}`)].join('\n')
}

function toldCheck(index: CodeIndex, { folder, command, ok, counts, failures, at }: CheckRun): string {
  // In another worktree it may be otherwise.
  if (folder !== index.root) return `\`${command}\``
  const changed = index.changedSince(at, LISTED + 1)
  const since = changed.length === 0 ? 'no code changed since' : `changed since: ${changed.length > LISTED ? `${changed.slice(0, LISTED).join(', ')} and more` : changed.join(', ')}`
  const how = `\`${command}\` ${ok ? 'passed' : 'failed'} ${ago(at)}${counts ? ` (${counts})` : ''}, ${since}`
  return ok || !failures ? how : `${how}\n    ${cut(failures, FAILURE_CHARS).replace(/\n+/g, '\n    ')}`
}

const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most)}…` : text)

function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 90) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 36 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

/** Paragraphs up to a number of characters; one that does not fit is cut at a line. */
class Budget {
  private readonly parts: string[] = []

  constructor(private left: number) {}

  add(part: string): void {
    if (!part || this.left < 80) return
    const text = part.length <= this.left ? part : `${part.slice(0, part.lastIndexOf('\n', this.left - 2))}\n  …`
    this.parts.push(text)
    this.left -= text.length + 1
  }

  text = (): string => this.parts.join('\n')
}
