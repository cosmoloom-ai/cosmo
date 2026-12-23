import { clip } from './types'

// The text side of the message box: which `@` or `/` word is being typed, what fits it and what is put in its place.
// The window uses this file as it is, so it needs nothing of Node.

/** A `@` or `/` word being typed: the place of its sign and what follows that up to the cursor. */
export interface Token {
  start: number
  query: string
}

/** The word starting with `trigger` that the cursor is in; null when it is in another kind of word or in none. */
export function tokenAt(text: string, cursor: number, trigger: string): Token | null {
  let start = cursor
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--
  return text[start] === trigger && start < cursor ? { start, query: text.slice(start + 1, cursor) } : null
}

/** Put `insert` and a space in place of the token; the new text and where the cursor goes, after the space. */
export function replaceToken(text: string, token: Token, cursor: number, insert: string): [text: string, cursor: number] {
  const before = `${text.slice(0, token.start)}${insert.trimEnd()} `
  return [before + text.slice(cursor).replace(/^ /, ''), before.length]
}

// ---- mentions ---------------------------------------------------------------------

/** A file or folder that `@` offers. */
export interface Mention {
  /** From the session's folder; a folder's ends in `/`. */
  path: string
  dir: boolean
}

/** The files and all the folders they are in. */
export function mentionEntries(files: readonly string[]): Mention[] {
  const dirs = new Set<string>()
  for (const file of files) {
    for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
      const dir = file.slice(0, end + 1)
      if (dirs.has(dir)) break
      dirs.add(dir)
    }
  }
  return [...[...dirs].sort().map((path) => ({ path, dir: true })), ...files.map((path) => ({ path, dir: false }))]
}

const HIDDEN = /(^|\/)\./

/** The `limit` entries that fit `query` best: by the name's start, then in the name, in the path, letters in this order; short paths first, hidden ones last. */
export function rankMentions(query: string, entries: readonly Mention[], limit: number): Mention[] {
  const wanted = query.toLowerCase()
  return entries
    .flatMap((entry) => {
      const rank = rankOf(entry.path.toLowerCase(), wanted)
      return rank === null ? [] : [{ entry, rank: rank + (!wanted.includes('.') && HIDDEN.test(entry.path) ? 4 : 0) }]
    })
    .sort((a, b) => a.rank - b.rank || a.entry.path.length - b.entry.path.length || (a.entry.path < b.entry.path ? -1 : 1))
    .slice(0, limit)
    .map(({ entry }) => entry)
}

function rankOf(path: string, wanted: string): number | null {
  const name = path.slice(path.lastIndexOf('/', path.length - 2) + 1)
  if (name.startsWith(wanted)) return 0
  if (name.includes(wanted)) return 1
  if (path.includes(wanted)) return 2
  let at = -1
  for (const letter of wanted) if ((at = path.indexOf(letter, at + 1)) < 0) return null
  return 3
}

/** How a message names a file: `@path`, in quotes when there is a space in it. */
export const mentionPath = (path: string): string => (/\s/.test(path) ? `@"${path}"` : `@${path}`)

// ---- commands and skills ----------------------------------------------------------

/** One row of the `/` list. */
export interface SlashItem {
  kind: 'command' | 'skill'
  /** As shown and searched (`review`, `frontend:lint`, `prompts:fix`). */
  name: string
  description: string
  /** What the command takes (`[file]`). */
  hint: string
  /** What choosing it writes (`/review`, `$pdf`). */
  insert: string
}

/** The most of a description that a row shows. */
export const MAX_DESCRIPTION = 140

export const slashCommand = (name: string, description: string, hint = ''): SlashItem => ({ kind: 'command', name, description: clip(description, MAX_DESCRIPTION), hint, insert: `/${name}` })

/** The rows that fit what follows `/`: commands before skills, and in each the names that start with it, that hold it, then the descriptions. */
export function filterSlash(items: readonly SlashItem[], query: string, limit: number): SlashItem[] {
  const wanted = query.toLowerCase()
  const rank = (item: SlashItem): number => {
    const name = item.name.toLowerCase()
    const fit = name.startsWith(wanted) ? 0 : name.includes(wanted) ? 1 : item.description.toLowerCase().includes(wanted) ? 2 : NaN
    return item.kind === 'skill' ? fit + 3 : fit
  }
  return items
    .map((item) => ({ item, rank: rank(item) }))
    .filter((row) => !Number.isNaN(row.rank))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ item }) => item)
}

// ---- quotes and choices -----------------------------------------------------------

const quoted = (lines: string[]): string => lines.map((line) => `> ${line}`).join('\n')

/** The words of a message, without its code blocks and the empty lines: what a quote of it says. A message of code alone keeps it. */
export function wordsOf(text: string): string {
  const words = text.replace(/^```[^]*?(?:^```\s*$|$(?![^]))/gm, '…').replace(/\n\s*\n/g, '\n').trim()
  return words === '…' ? text.trim() : words
}

/** The start of a message (at most `max` characters, six lines), quoted above the reply to it. */
export const replyQuote = (text: string, max: number): string => quoted(clip(wordsOf(text), max).split('\n').slice(0, 6))

/** Selected text quoted into the draft, with room for the user's words after it. */
export const selectionQuote = (text: string): string => `${quoted(text.trim().split('\n'))}\n\n`
