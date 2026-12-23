import { now } from '../model'
import { mapLimit } from '../util/async'
import * as claude from './claude'
import * as codex from './codex'
import { parse } from './json'
import { scanLines } from './scan_lines'
import { sessionFiles } from './session_files'
import type { HistoryAgent, Roots, SessionFile } from './session_files'
import { SessionSummary, summaryOf, wordsOf } from './session_list'
import { turnOf } from './turns'
import type { Turn } from './turns'
import { clip } from './types'

export interface SearchOptions {
  agent?: HistoryAgent | null
  /** Unix seconds: only conversations written since then. */
  since?: number | null
  /** Only conversations that ran in this folder or below it. */
  folder?: string | null
  /** Most hits (0: 50). */
  limit?: number
  /** Give up: the user typed on. */
  signal?: AbortSignal
}

/** A conversation that contains the query. */
export interface SearchHit {
  session: SessionSummary
  /** The first matching turn around the match, on one line. */
  snippet: string
  user: boolean
  /** How many turns match. */
  count: number
}

const MAX_DAYS = 3650
/** Files searched at once. */
const PARALLEL = 6
const SNIPPET = 160

/** The conversations with a turn that has every word of `query`, the last written first. Tool output is not searched. */
export async function search(roots: Roots, query: string, options: SearchOptions = {}): Promise<SearchHit[]> {
  const words = wordsOf(query)
  const { agent, folder, signal } = options
  const limit = options.limit || 50
  if (words.length === 0) return []
  const files = (await sessionFiles(roots, options.since ?? now() - MAX_DAYS * 86_400)).filter((f) => !agent || f.agent === agent)

  const searchFile = async (file: SessionFile): Promise<SearchHit | null> => {
    if (signal?.aborted) return null
    if (folder) {
      const session = await summaryOf(file)
      if (!session || !SessionSummary.inside(session, folder)) return null
    }
    const found = await matchesIn(file, words, signal).catch(() => null)
    const session = found && (await summaryOf(file))
    return session && { session, ...found }
  }
  const hits: SearchHit[] = []
  for (let at = 0; at < files.length && hits.length < limit && !signal?.aborted; at += PARALLEL * 4) {
    hits.push(...(await mapLimit(files.slice(at, at + PARALLEL * 4), PARALLEL, searchFile)).filter((hit) => hit !== null))
  }
  return hits.slice(0, limit)
}

async function matchesIn({ path, agent }: SessionFile, words: string[], signal?: AbortSignal): Promise<Omit<SearchHit, 'session'> | null> {
  const matches = new Matches(words)
  // As they are written in JSON: a quote in a word has a backslash there.
  const written = words.map((word) => JSON.stringify(word).slice(1, -1))
  const take = (line: string): void => {
    const lower = line.toLowerCase()
    // A line without any of the words matters only when it ends a reply.
    if (!lower.includes('"user"') && !written.some((word) => lower.includes(word))) return
    const v = parse(line)
    const turn = v && turnOf(v, agent)
    if (turn) matches.add(turn)
    // Claude writes one reply as many records, Codex each as a whole.
    if (agent === 'codex') matches.endReply()
  }
  await scanLines(path, 0, agent === 'claude' ? claude.TURNS : codex.TURNS, take, signal)
  matches.endReply()
  return matches.first && { ...matches.first, count: matches.count }
}

/** Counts the turns that have all the words. */
class Matches {
  count = 0
  first: { snippet: string; user: boolean } | null = null
  private reply: string[] = []

  constructor(private readonly words: string[]) {}

  add(turn: Turn): void {
    if (!turn.user) return void this.reply.push(turn.text)
    this.endReply()
    this.test(turn)
  }

  endReply(): void {
    if (this.reply.length > 0) this.test({ user: false, text: this.reply.join('\n\n') })
    this.reply = []
  }

  private test({ user, text }: Turn): void {
    const lower = text.toLowerCase()
    if (!this.words.every((word) => lower.includes(word))) return
    this.count++
    this.first ??= { snippet: snippet(text, this.words[0]!, SNIPPET), user }
  }
}

/** `text` around the first `word`, on one line. */
export function snippet(text: string, word: string, width: number): string {
  const flat = text.trim().replace(/\s+/g, ' ')
  const at = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(flat)?.index ?? 0
  const start = Math.max(0, at - Math.floor(width / 3))
  return (start > 0 ? '…' : '') + clip(flat.slice(start), width)
}
