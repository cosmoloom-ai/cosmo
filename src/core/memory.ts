import fs from 'node:fs'
import path from 'node:path'
import { tf } from './i18n'
import { fileSlug, now } from './model'
import { decodeUtf8, readIfThere } from './store/files'
import { logWarn, type Store, withLock, writeAtomic } from './store'
import { reason } from './util/paths'

/**
 * Shared memory: Markdown notes in `.cosmo/memory/`. Every agent reads them before it works and adds what it learned, so all
 * of them go on from the same knowledge. The user's own notes (`Store.notesDir`) are kept the same way.
 */
export interface Note {
  /** The file name without `.md`. */
  name: string
  body: string
  modified: number
}

const README = `# Cosmo shared memory

Every agent working in this workspace reads these notes first and keeps them current.

- One topic per file, Markdown.
- Write decisions, conventions, gotchas and progress; not secrets.
- Add to a note with \`cosmo memory add <topic> "text"\`, or edit the file directly.
`

const notePath = (dir: string, name: string): string => path.join(dir, `${name}.md`)

/** Says what the notes are for, beside the first one: a project without notes gets no file it did not ask for. */
export function ensureReadme(store: Store): void {
  const file = notePath(store.memoryDir(), 'README')
  if (!fs.existsSync(file) && namesIn(store.memoryDir()).length > 0) writeAtomic(file, README)
}

export const list = (store: Store): Note[] => listIn(store.memoryDir())

/** The notes in `dir`, README first, then the newest. */
export function listIn(dir: string): Note[] {
  const rank = (note: Note): number => (note.name === 'README' ? Infinity : note.modified)
  return namesIn(dir).flatMap((name) => readNote(dir, name) ?? []).sort((a, b) => rank(b) - rank(a))
}

function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((file) => file.endsWith('.md')).map((file) => file.slice(0, -'.md'.length))
  } catch {
    return []
  }
}

/** Null when it was deleted just now, or is no file. */
function readNote(dir: string, name: string): Note | null {
  const file = notePath(dir, name)
  try {
    const modified = Math.floor(fs.statSync(file).mtimeMs / 1000)
    return { name, body: fs.readFileSync(file, 'utf8'), modified }
  } catch {
    return null
  }
}

/** The file name of the note for a topic. Letters of every language stay: `Kararlar` and `Öneriler` are two notes. */
export const noteName = (topic: string): string => fileSlug(topic)

/** The editor's save was refused and nothing written; the message is for the user. */
export class SaveError extends Error {
  constructor(
    /** `exists`: another note has this file name. `changed_on_disk`: an agent or someone else changed it since it was opened. */
    readonly kind: 'exists' | 'changed_on_disk',
    name: string
  ) {
    super(tf(`memory.save_${kind}`, { name }))
    this.name = 'SaveError'
  }
}

/** The note the editor has open: its name and the text it loaded. */
export interface Opened {
  name: string
  loaded: string
}

/**
 * Save the editor's note in `dir` (`opened` is null for a new one) and return its name. Nothing is overwritten: a new or
 * renamed note whose file name is taken is refused, and so is one whose file no longer holds what the editor loaded. One
 * deleted meanwhile is written again.
 */
export function saveIn(dir: string, name: string, body: string, opened: Opened | null): string {
  const typed = name.trim()
  const wanted = noteName(typed)
  // Where only the case differs it is the same file on macOS and Windows: removing the "old" one would delete the note.
  const renamed = !opened || (typed !== opened.name && wanted.toLowerCase() !== opened.name.toLowerCase())
  const target = renamed ? wanted : opened.name
  const file = notePath(dir, target)
  const old = opened && notePath(dir, opened.name)
  return locked(old ? [file, old] : [file], () => {
    if (renamed && fs.existsSync(file)) throw new SaveError('exists', target)
    const onDisk = old && readIfThere(old)
    if (onDisk && !onDisk.equals(Buffer.from(opened!.loaded))) throw new SaveError('changed_on_disk', opened!.name)
    if (!onDisk || renamed || !onDisk.equals(Buffer.from(body))) writeAtomic(file, body)
    if (renamed && onDisk) removeOld(old!, file)
    return target
  })
}

function removeOld(old: string, file: string): void {
  try {
    fs.unlinkSync(old)
  } catch (e) {
    logWarn(`renamed note saved as ${file}, but ${old} stays: ${reason(e)}`)
  }
}

/** With the lock of every file, taken in one order, so that two savers never wait for each other. */
function locked<T>(files: string[], fn: () => T): T {
  return [...new Set(files)].sort().reduceRight<() => T>((inner, file) => () => withLock(file, inner), fn)()
}

/** Add a dated entry to a topic, made when missing; returns the note's name. One that cannot be read is an error, never replaced. */
export function append(store: Store, topic: string, author: string, text: string): string {
  const name = noteName(topic)
  const file = notePath(store.memoryDir(), name)
  return withLock(file, () => {
    const bytes = readIfThere(file)
    const body = bytes ? decodeUtf8(bytes) : `# ${topic.trim()}\n`
    if (body === null) throw new Error(`${file} is not UTF-8 text`)
    writeAtomic(file, `${body}\n- ${text.trim()} (${author}, t=${now()})\n`)
    ensureReadme(store)
    return name
  })
}

/** Bytes of notes that go into an agent's prompt; the others are listed by name. */
const PROMPT_BUDGET = 8000
const SUMMARY_LENGTH = 100

/** The first line that says something, for the index. */
export function summary(body: string): string {
  const said = body.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')) ?? ''
  const letters = [...said.replace(/^[-*+] +/, '')]
  return letters.length > SUMMARY_LENGTH ? `${letters.slice(0, SUMMARY_LENGTH).join('')}…` : letters.join('')
}

/** What every agent is told of the memory: where it is, an index of the notes, and the newest that fit in full. */
export function promptPreamble(store: Store): string {
  const intro =
    `Shared memory lives in \`${store.memoryDir()}\`. Did you learn something the next agent cannot see in the code (a decision, a ` +
    'trap, a convention nobody wrote down)? Then add it before you finish: `cosmo memory add <topic> "text"`.\n'
  // The README as Cosmo writes it only says the same again.
  const notes = list(store).filter((n) => n.name !== 'README' || n.body.trim() !== README.trim()).sort((a, b) => b.modified - a.modified)
  if (notes.length === 0) return `${intro}\nNo notes yet.\n`
  const index = notes.map((n) => `- \`${n.name}.md\` — ${summary(n.body)}\n`).join('')
  let left = PROMPT_BUDGET
  const inline = notes.flatMap(({ name, body }) => {
    const text = body.trim()
    const size = Buffer.byteLength(text)
    if (size === 0 || size > left) return []
    left -= size
    return `\n#### ${name}.md\n${text}\n`
  })
  const contents = inline.length > 0 ? `\nNote contents (the newest that fit; open the others when you need them):\n${inline.join('')}` : ''
  return `${intro}\nNotes (newest first; read those that matter for your task):\n${index}${contents}`
}
