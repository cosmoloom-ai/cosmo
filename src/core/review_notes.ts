/**
 * Review notes on a worktree's diff: a note sits on a line or a range of a file, stays until it is resolved or removed, and the
 * unresolved ones go to an agent as one batch. A note remembers the text of its line, so it follows that line when edits move it.
 * Kept in `.cosmo/worktrees/`, which is out of git.
 */
import { newId, now } from './model'
import type { Store } from './store'
import { bool, fields, num, optNum, str } from './util/fields'
import { removeWhere } from './util/lists'
import { WorktreeLists } from './worktree_lists'

export interface Note {
  id: string
  path: string
  /** The first line, when the note covers several. */
  start: number | null
  /** The (last) line, 1-based in the new file; 0: the file as a whole. */
  line: number
  body: string
  /** The text of `line` when the note was left. */
  anchor: string
  created_at: number
  /** When it was handed to an agent. */
  sent_at: number | null
  resolved: boolean
}

export const Note = {
  from(raw: unknown): Note {
    const f = fields(raw)
    return {
      id: str(f.id, ''),
      path: str(f.path, ''),
      start: optNum(f.start),
      line: num(f.line, 0),
      body: str(f.body, ''),
      anchor: str(f.anchor, ''),
      created_at: num(f.created_at, 0),
      sent_at: optNum(f.sent_at),
      resolved: bool(f.resolved, false)
    }
  }
}

const notes = new WorktreeLists('worktrees/review-notes.json', Note.from)

/** The notes of a worktree, oldest first. */
export const list = (store: Store, worktree: string): Note[] => notes.of(store, worktree)

/** Leave a note on `line` (or `start` to `line`) of `path`; `anchor` is the text of that line. */
export function add(store: Store, worktree: string, path: string, start: number | null, line: number, anchor: string, body: string): Note {
  const range = start !== null && start < line ? start : null
  const note: Note = { id: newId('note'), path, start: range, line, body: body.trim(), anchor, created_at: now(), sent_at: null, resolved: false }
  notes.update(store, worktree, (all) => all.push(note))
  return note
}

function change(store: Store, worktree: string, ids: string[], set: (note: Note) => void): void {
  notes.update(store, worktree, (all) => all.filter((n) => ids.includes(n.id)).forEach(set))
}

export const setResolved = (store: Store, worktree: string, id: string, resolved: boolean): void =>
  change(store, worktree, [id], (note) => (note.resolved = resolved))

/** Mark notes as handed to an agent. */
export function markSent(store: Store, worktree: string, ids: string[]): void {
  const at = now()
  change(store, worktree, ids, (note) => (note.sent_at = at))
}

export function remove(store: Store, worktree: string, id: string): void {
  notes.update(store, worktree, (all) => removeWhere(all, (n) => n.id === id))
}

/** Remove every note, or only the resolved ones. */
export function clear(store: Store, worktree: string, resolvedOnly: boolean): void {
  notes.update(store, worktree, (all) => removeWhere(all, (n) => !resolvedOnly || n.resolved))
}

/**
 * Where a note's line is in the file now (`lines`: its text): unchanged when its text is still there, else the nearest line with the
 * same text, else where it was.
 */
export function relocate(note: Note, lines: readonly string[]): number {
  const want = note.anchor.trim()
  if (!want || lines[note.line - 1]?.trim() === want) return note.line
  for (let away = 1; away < Math.max(note.line, lines.length); away++) {
    if (lines[note.line - 1 - away]?.trim() === want) return note.line - away
    if (lines[note.line - 1 + away]?.trim() === want) return note.line + away
  }
  return note.line
}

/** The note as it stands in the file now: its line where it moved to, its range moved with it. */
export function moved(note: Note, lines: readonly string[]): Note {
  const line = relocate(note, lines)
  if (line === note.line) return note
  return { ...note, line, start: note.start === null ? null : Math.max(1, note.start + line - note.line) }
}

const escaped = (text: string): string => text.replace(/[\\"\r\n]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\r': '\\r', '\n': '\\n' })[c]!)

function formatNote(note: Note): string {
  const place = note.line === 0 ? 'Scope: file' : note.start === null || note.start === note.line ? `Line: ${note.line}` : `Lines: ${note.start}-${note.line}`
  return `File: ${note.path}\n${place}\nUser comment: "${escaped(note.body)}"`
}

/** The batch for an agent. Give it the notes as they stand now (`moved`), or it looks at the wrong lines. */
export const formatNotes = (all: Note[]): string => all.map(formatNote).join('\n\n')
