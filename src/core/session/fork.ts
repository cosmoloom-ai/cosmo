import fsp from 'node:fs/promises'
import path from 'node:path'
import { LineReader } from '../util/line_reader'
import { filled, parse, text } from './json'
import type { Json } from './json'
import { latestTurns } from './turns'
import type { Turn } from './turns'
import { newUuid } from './uuid'

// "Fork from this response", side chats and "Rewind to here". Claude forks the conversation itself: the records up to a
// message are copied into the transcript of a new session, which is then resumed; Rewind cuts the same way before the
// chosen prompt. No other agent can do this from its terminal, so there the conversation goes into a file that the fork's
// first message points to.

/** The Claude record a chat entry came from: its key is `c:<uuid>:<i>:<part>`. */
export const recordUuid = (key: string): string | null => /^c:([^:]+):/.exec(key)?.[1] ?? null

/** An entry's key after `copyClaudeThrough` renamed its record; null when the record was not copied. */
export function rekey(key: string, renamed: ReadonlyMap<string, string>): string | null {
  const old = recordUuid(key)
  const uuid = old === null ? undefined : renamed.get(old)
  return uuid === undefined ? null : key.replace(old!, uuid)
}

const SLICE = 1 << 20

/** The records of a transcript, piece by piece (it can be hundreds of megabytes long). */
async function* records(file: string): AsyncGenerator<Json[]> {
  const reader = new LineReader(file)
  for (let found = await reader.read(SLICE); found.lines.length > 0; found = await reader.read(SLICE)) {
    yield found.lines.map(parse).filter((v) => v !== null)
  }
}

/**
 * Where Rewind cuts for a prompt: the record before it (`parent` null: the prompt is the conversation's first). The note
 * before a local command goes with it, or the next prompt would be read as that command. Null when the prompt is not in
 * the transcript.
 */
export async function claudePromptParent(file: string, prompt: string): Promise<{ parent: string | null } | null> {
  const beforeNote = new Map<string, string | null>()
  for await (const piece of records(file)) {
    for (const v of piece) {
      if (text(v.type) !== 'user') continue
      const parent = filled(v.parentUuid)
      if (text(v.uuid) === prompt) return { parent: parent !== null && beforeNote.has(parent) ? beforeNote.get(parent)! : parent }
      if (v.isMeta && text(v.message?.content).startsWith('<local-command-caveat>')) beforeNote.set(text(v.uuid), parent)
    }
  }
  return null
}

/**
 * Copy the conversation of a Claude transcript up to the record `through` into a new session beside it: the records on the
 * chain of parents that ends there, with new ids. Gives the new transcript and the new id of each copied record.
 */
export async function copyClaudeThrough(file: string, through: string, session: string): Promise<{ path: string; renamed: Map<string, string> }> {
  const parents = new Map<string, string | null>()
  for await (const piece of records(file)) for (const v of piece) if (filled(v.uuid)) parents.set(text(v.uuid), filled(v.parentUuid))
  if (!parents.has(through)) throw new Error(`message ${through} is not in the conversation`)
  const renamed = new Map<string, string>()
  for (let at: string | null = through; at !== null && !renamed.has(at); at = parents.get(at) ?? null) renamed.set(at, newUuid())

  const copy = path.join(path.dirname(file), `${session}.jsonl`)
  const unfinished = `${copy}.tmp~`
  const out = await fsp.open(unfinished, 'w')
  try {
    for await (const piece of records(file)) {
      const copied = piece.filter((v) => renamed.has(text(v.uuid)) && !v.isSidechain)
      if (copied.length > 0) await out.appendFile(copied.map((v) => `${JSON.stringify(renewed(v, session, renamed))}\n`).join(''))
    }
  } finally {
    await out.close()
  }
  await fsp.rename(unfinished, copy)
  return { path: copy, renamed }
}

/** A record as part of the new session: every link to a copied record follows its new id. */
function renewed(v: Json, session: string, renamed: ReadonlyMap<string, string>): object {
  const out: Record<string, unknown> = { ...v, sessionId: session }
  for (const [key, value] of Object.entries(out)) if (/uuid$/i.test(key)) out[key] = renamed.get(String(value)) ?? value
  // A parent that is not copied is no parent any more.
  if (!renamed.has(text(v.parentUuid))) out.parentUuid = null
  return out
}

/** A conversation as a file for another agent: oldest first; when it is long the newest turns are kept, each cut to `each`. */
export function carryText(title: string, turns: readonly Turn[], max: number, each = 4000): string {
  const head = `Earlier conversation of "${title}", which this chat continues (oldest first).\n`
  return head + latestTurns(turns, max - head.length, each).text
}

/** The first message of such a fork: where the earlier conversation is, then what the user wrote. */
export function carriedMessage(file: string, words: string): string {
  return `This chat continues an earlier conversation; read it first: ${file}\n\n${words.trim()}`
}

/** Commands of the chat itself: `/fork`, `/btw <question>` or `/side <question>` (asked in a fork beside the chat), `/exit`. */
export type ForkCommand = { kind: 'fork' } | { kind: 'side'; value: string } | { kind: 'exit' }

export function parseCommand(typed: string): ForkCommand | null {
  const [, word, rest] = /^\s*(\/\w+)(?:\s+([^]*?))?\s*$/.exec(typed) ?? []
  if (rest) return word === '/btw' || word === '/side' ? { kind: 'side', value: rest } : null
  return word === '/fork' ? { kind: 'fork' } : word === '/exit' || word === '/quit' ? { kind: 'exit' } : null
}
