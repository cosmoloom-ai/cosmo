import fsp from 'node:fs/promises'
import path from 'node:path'
import { now } from '../model'
import { mapLimit } from '../util/async'
import { canonical, comparable } from '../util/paths'
import { filled, parse, seconds, text } from './json'
import type { Json } from './json'
import { sessionFiles } from './session_files'
import type { HistoryAgent, Roots, SessionFile } from './session_files'
import { subagentCount, turnOf } from './turns'
import { clip, oneLine } from './types'

/** One conversation on disk. */
export interface SessionSummary {
  agent: HistoryAgent
  /** The agent's own session id (what its resume flag takes). */
  id: string
  path: string
  cwd: string
  branch: string | null
  model: string | null
  /** The name the agent or the user gave it, else the first prompt's line. */
  title: string
  first_prompt: string
  last_prompt: string
  /** Unix seconds. */
  created: number
  updated: number
  /** Claude subagents run in this session. */
  subagents: number
}

/** All that a filter looks at, by session: views ask again with every key typed. */
const haystacks = new WeakMap<SessionSummary, string>()

export const SessionSummary = {
  /** Whether every word of `query` is in its title, folder, branch, model, prompts or id. */
  matches(s: SessionSummary, query: string): boolean {
    let all = haystacks.get(s)
    if (all === undefined) {
      all = [s.title, s.cwd, s.branch, s.model, s.first_prompt, s.last_prompt, s.id].join('\n').toLowerCase()
      haystacks.set(s, all)
    }
    return wordsOf(query).every((word) => all.includes(word))
  },

  /** Whether it ran in `folder` or below it. */
  inside(s: SessionSummary, folder: string): boolean {
    // Agents write real paths. The session's own folder may be gone, so only text is compared.
    const cwd = comparable(s.cwd)
    return [folder, canonical(folder)].map(comparable).some((dir) => dir !== '' && (cwd === dir || cwd.startsWith(`${dir}/`)))
  },

  /** The command that resumes it in a terminal. */
  resumeCommand: (s: SessionSummary): string => (s.agent === 'codex' ? `codex resume ${s.id}` : `claude --resume ${s.id}`)
}

export const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean)

/** Conversations of every agent, the last written first: at most `limit`, written in the last `days` days. */
export async function scan(roots: Roots, days: number, limit: number): Promise<SessionSummary[]> {
  const files = await sessionFiles(roots, now() - days * 86_400)
  const found: SessionSummary[] = []
  // Some files hold no conversation, so more than `limit` may have to be read.
  for (let at = 0; at < files.length && found.length < limit; ) {
    const next = files.slice(at, (at += Math.max(16, limit - found.length)))
    found.push(...(await mapLimit(next, 16, summaryOf)).filter((s) => s !== null))
  }
  return found.slice(0, limit)
}

const known = new Map<string, { size: number; modified: number; summary: SessionSummary | null }>()
const MAX_KNOWN = 20_000

/** What a conversation is about (null: there is none in the file). Read again only when the file changed. */
export async function summaryOf(file: SessionFile): Promise<SessionSummary | null> {
  const last = known.get(file.path)
  if (last?.size === file.size && last.modified === file.modified) return last.summary
  const summary = await summarize(file).catch(() => null)
  if (known.size >= MAX_KNOWN) known.clear()
  known.set(file.path, { size: file.size, modified: file.modified, summary })
  return summary
}

/** Bytes read from each end of a file, and when those hold no prompt (instructions can be long). */
const ENDS = 64 * 1024
const LONG_ENDS = 512 * 1024

async function summarize(file: SessionFile): Promise<SessionSummary | null> {
  let facts = await factsOf(file, ENDS)
  if (!(facts.first && facts.cwd) && file.size > 2 * ENDS) facts = await factsOf(file, LONG_ENDS)
  const id = file.agent === 'claude' ? path.basename(file.path, '.jsonl') : facts.id
  const { cwd, branch, model, first, last, created } = facts
  const title = facts.custom ?? facts.given ?? first
  if (!id || !title) return null
  const updated = Math.floor(file.modified / 1000)
  const subagents = file.agent === 'claude' ? await subagentCount(file.path) : 0
  return {
    agent: file.agent, id, path: file.path, cwd, branch, model, title: oneLine(title, 120), first_prompt: first, last_prompt: last,
    created: created ?? updated, updated, subagents
  }
}

async function factsOf(file: SessionFile, ends: number): Promise<Facts> {
  const facts = new Facts(file.agent)
  for (const line of await endsOf(file, ends)) facts.add(parse(line))
  return facts
}

/** The lines at the start and the end of a file. One cut in the middle is no JSON and falls out by itself. */
async function endsOf({ path: file, size }: SessionFile, max: number): Promise<string[]> {
  const handle = await fsp.open(file, 'r')
  try {
    const read = async (from: number, length: number): Promise<string[]> => {
      const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(length), 0, length, from)
      return buffer.toString('utf8', 0, bytesRead).split('\n')
    }
    return size <= 2 * max ? await read(0, size) : [...(await read(0, max)), ...(await read(size - max, max))]
  } finally {
    await handle.close()
  }
}

/** Collects what a conversation is about from its records. */
class Facts {
  id = ''
  cwd = ''
  branch: string | null = null
  model: string | null = null
  created: number | null = null
  first = ''
  last = ''
  /** The titles the agent gave and the user gave. */
  given: string | null = null
  custom: string | null = null

  constructor(private readonly agent: HistoryAgent) {}

  add(v: Json | null): void {
    if (!v) return
    const turn = turnOf(v, this.agent)
    if (turn?.user) {
      this.last = clip(turn.text, 2000)
      this.first ||= this.last
    }
    if (this.agent === 'claude') this.claude(v)
    else this.codex(v)
  }

  private claude(v: Json): void {
    switch (text(v.type)) {
      case 'ai-title':
        this.given = filled(v.aiTitle) ?? this.given
        break
      case 'custom-title':
        this.custom = filled(v.customTitle) ?? filled(v.title) ?? this.custom
        break
      case 'summary':
        this.given ??= filled(v.summary)
    }
    this.cwd ||= text(v.cwd)
    this.branch = filled(v.gitBranch) ?? this.branch
    const model = filled(v.message?.model)
    if (model !== null && !model.startsWith('<')) this.model = model
    this.created ??= seconds(v.timestamp)
  }

  private codex(v: Json): void {
    const p = v.payload
    if (text(v.type) === 'session_meta') {
      this.id = text(p?.id)
      this.cwd = text(p?.cwd)
      this.branch = filled(p?.git?.branch)
      this.created = seconds(p?.timestamp) ?? seconds(v.timestamp)
    } else if (text(v.type) === 'turn_context') {
      this.model = filled(p?.model) ?? this.model
    }
  }
}
