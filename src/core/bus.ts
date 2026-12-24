import fs from 'node:fs'
import path from 'node:path'
import { newId, now, slug } from './model'
import { appendLine, logWarn, type Store, withLock, writeAtomic } from './store'
import { bool, fields, num, oneOf, optStr, str } from './util/fields'
import { reason } from './util/paths'

/**
 * Messages between agents, Cosmo and the user, as plain files, so that any agent can take part through the `cosmo` command:
 * `.cosmo/bus/outbox.jsonl` holds what agents post (Cosmo routes it), `<run>.jsonl` is the mailbox of a run, read up to the
 * byte in `<run>.cursor`, and `<run>.decisions/` has the user's answers to permission requests a hook holds.
 */

const KINDS = ['ask', 'send', 'done', 'status', 'reply'] as const

/**
 * `ask`: a question or approval for the user · `send`: a message to another session (`to`: its id or title) or to `user` ·
 * `done`: the answer of one that was handed work, from Cosmo · `status`: `body` is working or waiting · `reply`: the user's answer to the
 * `ask` in `reply_to`.
 */
export type Kind = (typeof KINDS)[number]

export interface Envelope {
  id: string
  ts: number
  kind: Kind
  from_run: string | null
  /** The title of that session; Cosmo knows it better than who posts. */
  from: string
  to: string | null
  body: string
  approval: boolean
  /** Of a `done`: the work was not done; `body` says why. */
  failed: boolean
  reply_to: string | null
}

export const Envelope = {
  new_: (kind: Kind, from: string, body: string): Envelope => ({
    id: newId('m'), ts: now(), kind, from_run: null, from, to: null, body, approval: false, failed: false, reply_to: null
  }),

  /** Throws for a message this version cannot read. */
  from(raw: unknown): Envelope {
    const f = fields(raw)
    return {
      id: str(f.id, ''),
      ts: num(f.ts, 0),
      kind: f.kind === undefined ? 'send' : oneOf(f.kind, KINDS),
      from_run: optStr(f.from_run),
      from: str(f.from, ''),
      to: optStr(f.to),
      body: str(f.body, ''),
      approval: bool(f.approval, false),
      failed: bool(f.failed, false),
      reply_to: optStr(f.reply_to)
    }
  },

  /** How the receiving agent sees it. */
  render({ kind, from, from_run, body, failed }: Envelope): string {
    const who = kind === 'reply' ? 'from="user"' : `from="${from.replaceAll('"', "'")}"${from_run ? ` id="${from_run}"` : ''}`
    return `<cosmo ${who} kind="${kind}"${failed ? ' failed="true"' : ''}>\n${body.trim()}\n</cosmo>`
  }
}

/** A file larger than this is emptied once everything in it has been read. */
const COMPACT_AT = 256 * 1024

const append = (file: string, message: Envelope): void => appendLine(file, JSON.stringify(message))
const sizeOf = (file: string): number => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0

/** A line of a message file, and the bytes it takes. */
interface Line {
  /** Null: not a message this version can read. */
  message: Envelope | null
  start: number
  end: number
}

/** The complete lines from byte `offset` on (from the start when the file was emptied since); a writer may be in the middle of the last. */
function linesFrom(file: string, offset: number): Line[] {
  const size = sizeOf(file)
  let start = offset > size ? 0 : offset
  if (start === size) return []
  const bytes = readBytes(file, start)
  const lines: Line[] = []
  for (let from = 0; ; ) {
    const newline = bytes.indexOf(10, from)
    if (newline < 0) return lines
    const end = start + newline + 1 - from
    lines.push({ message: parse(bytes.toString('utf8', from, newline)), start, end })
    start = end
    from = newline + 1
  }
}

function readBytes(file: string, start: number): Buffer {
  const fd = fs.openSync(file, 'r')
  try {
    const bytes = Buffer.allocUnsafe(Math.max(fs.fstatSync(fd).size - start, 0))
    return bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, start))
  } finally {
    fs.closeSync(fd)
  }
}

function parse(line: string): Envelope | null {
  try {
    return Envelope.from(JSON.parse(line))
  } catch {
    return null
  }
}

const messages = (lines: Line[]): Envelope[] => lines.flatMap(({ message }) => message ?? [])

// ---- outbox ----

const outbox = (store: Store): string => path.join(store.busDir(), 'outbox.jsonl')

export const post = (store: Store, message: Envelope): void => append(outbox(store), message)
export const outboxLen = (store: Store): number => sizeOf(outbox(store))

/** What was posted from byte `offset` on, and where to go on from. */
export function readOutbox(store: Store, offset: number): [Envelope[], number] {
  const lines = linesFrom(outbox(store), offset)
  return [messages(lines), lines.at(-1)?.end ?? Math.min(offset, outboxLen(store))]
}

/** Empty the outbox once it is large and read to its end; returns where to go on from. */
export function compactOutbox(store: Store, offset: number): number {
  if (offset < COMPACT_AT) return offset
  const file = outbox(store)
  try {
    return withLock(file, () => {
      if (sizeOf(file) !== offset) return offset
      fs.truncateSync(file)
      return 0
    })
  } catch (e) {
    logWarn(`the outbox stays large: ${reason(e)}`)
    return offset
  }
}

// ---- mailboxes ----

const mailbox = (store: Store, run: string): string => path.join(store.busDir(), `${run}.jsonl`)
const cursorFile = (store: Store, run: string): string => path.join(store.busDir(), `${run}.cursor`)

/** How far a run read its mailbox. */
function cursor(store: Store, run: string): number {
  try {
    return Number.parseInt(fs.readFileSync(cursorFile(store, run), 'utf8'), 10) || 0
  } catch {
    return 0
  }
}

const unread = (store: Store, run: string): Line[] => linesFrom(mailbox(store, run), cursor(store, run))

export const deliver = (store: Store, run: string, message: Envelope): void => append(mailbox(store, run), message)

export function hasUnread(store: Store, run: string): boolean {
  const [size, read] = [sizeOf(mailbox(store, run)), cursor(store, run)]
  return size > 0 && size !== read
}

/**
 * The unread messages of a run, which count as read then. The app, which types them into an idle agent, and `cosmo wait` in
 * the agent's shell both read through here, so each message is taken once.
 */
export function takeMailbox(store: Store, run: string): Envelope[] {
  // Without a lock when there is nothing: whoever waits for a change in this folder would see the lock come and go.
  if (!hasUnread(store, run)) return []
  const file = mailbox(store, run)
  return withLock(file, () => {
    const lines = unread(store, run)
    const end = lines.at(-1)?.end
    if (end === undefined) return []
    const empty = end >= COMPACT_AT && end === sizeOf(file)
    if (empty) fs.truncateSync(file)
    writeAtomic(cursorFile(store, run), empty ? '0' : String(end))
    return messages(lines)
  })
}

/**
 * The answer to question `ask`, taken out of the mailbox alone: every other unread message stays there, in order, for
 * `takeMailbox`. Null while there is none.
 */
export function takeReply(store: Store, run: string, ask: string): Envelope | null {
  const find = (): Line | undefined => unread(store, run).find(({ message }) => message?.reply_to === ask)
  if (!find()) return null
  const file = mailbox(store, run)
  return withLock(file, () => {
    const found = find()
    if (!found) return null
    const all = fs.readFileSync(file)
    // The cursor is before it, and still points at the first unread one.
    writeAtomic(file, Buffer.concat([all.subarray(0, found.start), all.subarray(found.end)]))
    return found.message
  })
}

// ---- permission decisions ----

/** Where a hook that holds permission requests of `run` finds the answers. */
export const decisionsDir = (store: Store, run: string): string => path.join(store.busDir(), `${run}.decisions`)

const decisionFile = (store: Store, run: string, request: string): string => path.join(decisionsDir(store, run), slug(request))

export const writeDecision = (store: Store, run: string, request: string, allow: boolean): void =>
  writeAtomic(decisionFile(store, run, request), allow ? 'allow' : 'deny')

/** Whether the user allowed the request, once; null: not answered yet. */
export function takeDecision(store: Store, run: string, request: string): boolean | null {
  const file = decisionFile(store, run, request)
  try {
    const answer = fs.readFileSync(file, 'utf8')
    fs.rmSync(file, { force: true })
    return answer.trim() === 'allow'
  } catch {
    return null
  }
}

/** The run is deleted: so is all the bus keeps for it. */
export function forgetRun(store: Store, run: string): void {
  for (const file of [mailbox(store, run), cursorFile(store, run), decisionsDir(store, run)]) fs.rmSync(file, { recursive: true, force: true })
}
