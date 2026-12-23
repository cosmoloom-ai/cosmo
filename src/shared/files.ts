import type { DiffLine } from '../core/git'
import type { FolderEntry } from '../core/files'

/** What the window knows of the files of a project. A path is relative to its root and has `/` between its parts. */

export type { DiffLine, FolderEntry }

/** `root`: an open workspace, or a worktree of it. */
export interface FilePlace {
  root: string
  path: string
}

/** Parts of a text that were replaced, by their places in the text before: in order, none over another. */
export type TextChange = [from: number, to: number, insert: string]

/** A file as the editor gets it. The window counts its edits: the text it was given is version 0. */
export type Opened =
  | { kind: 'text'; id: number; text: string; eol: 'lf' | 'crlf'; read_only: boolean; state: DocumentState }
  | { kind: 'missing' | 'folder' }
  | { kind: 'binary'; size: number }
  /** Too large to edit; `head` is its first part. */
  | { kind: 'large'; size: number; head: string }

export interface DocumentState {
  /** The version of the text that is on the disk. */
  saved: number
  /**
   * Why nothing is written at the moment. `changed`: someone else changed the same lines · `gone`: the file is not there, or no text any
   * more · `merging`: the conflicts of a merge are in the text · `failed`: it could not be written.
   */
  held: null | 'changed' | 'gone' | 'merging' | 'failed'
  /** Counts what happened on the disk, so that a message the user put away comes back when there is something new. */
  revision: number
  /** What the system said when the file could not be written. */
  problem: string | null
  eol: 'lf' | 'crlf'
}

/**
 * A text the window should show instead of its own, made for its version `over`: it takes it, unless the user typed on meanwhile.
 * `disk`: what the file holds now · `merged`: both changes · `conflicts`: both, with markers · `formatted`: by the project's formatter.
 */
export interface Offer {
  id: number
  kind: 'disk' | 'merged' | 'conflicts' | 'formatted'
  text: string
  over: number
}

export type DocumentPatch = { state: DocumentState } | { offer: Offer } | { moved: string }

/** What of a file differs from the last commit: `lines` new lines from `line` on took the place of `old`. */
export interface Hunk {
  /** From 1; for a deletion the line it was before. */
  line: number
  lines: number
  old: string[]
}

export interface FileChanges {
  hunks: Hunk[]
  added: number
  removed: number
}

/** git's letter for each changed path; an untracked folder stands for all in it and ends with `/`. */
export type GitLetters = Record<string, string>

export interface BlameInfo {
  sha: string
  author: string
  /** Unix seconds. */
  time: number
  summary: string
}

/** What the Code page looks like in a workspace, for the next start. */
export interface CodeView {
  tabs: string[]
  /** The file that was worked in. */
  active: string | null
  /** The file beside it, when there were two. */
  other: string | null
  /** The active file is the right one of the two. */
  is_right: boolean
  /** Open folders of the tree. */
  open: string[]
  /** Files opened lately, the latest first. */
  recent: string[]
}

/** Something that can be undone for a while. */
export interface Undoable {
  /** Null: it cannot be undone from here. */
  undo: number | null
}

export interface SearchQuery {
  root: string
  /** The folder to search in; empty: everywhere. */
  scope: string
  query: string
  case_sensitive: boolean
  whole_word: boolean
  regex: boolean
  include: string
  exclude: string
}

export interface SearchMatch {
  line: number
  start: number
  end: number
  text: string
}

export interface SearchFile {
  path: string
  matches: SearchMatch[]
}

/** A search: files come as patches while it goes on, `done` at the end. */
export interface SearchState {
  files: SearchFile[]
  total: number
  truncated: boolean
  done: boolean
}
export type SearchPatch = { found: SearchFile[] } | { done: { total: number; truncated: boolean } }

export interface QuickOpenList {
  files: string[]
  /** Files git ignores, only when something was typed. */
  ignored: string[]
  /** The files are still being listed. */
  reading: boolean
}

export type KernelState = 'off' | 'starting' | 'idle' | 'busy'

export interface PythonChoice {
  label: string
  program: string
}
