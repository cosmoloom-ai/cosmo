import fsp from 'node:fs/promises'
import path from 'node:path'
import { Chat } from './chat'
import * as claude from './claude'
import * as codex from './codex'
import { Emit } from './emit'
import { parse, text } from './json'
import type { Json } from './json'
import { scanLines } from './scan_lines'
import type { Marks } from './scan_lines'
import { subagentsDir } from './session_files'
import type { HistoryAgent } from './session_files'
import { clip } from './types'
import type { ChatEntry, PlanStep } from './types'

/** One turn of a conversation: the user's prompt or the agent's reply. */
export interface Turn {
  user: boolean
  text: string
}

/** What a record of a transcript says in the conversation; null for tools, notes and the like. */
export function turnOf(v: Json, agent: HistoryAgent): Turn | null {
  if (agent === 'codex') return codex.said(v)
  return v.isSidechain ? null : claude.said(v)
}

/** A Claude subagent of a session. */
export interface Subagent {
  id: string
  path: string
  description: string
  agent_type: string
  /** The `Task` / `Agent` tool call that started it. */
  tool_use: string
  model: string | null
}

const SUBAGENT = /^agent-(.+)\.jsonl$/

/** How many subagents the session of `transcript` ran. */
export async function subagentCount(transcript: string): Promise<number> {
  return (await fsp.readdir(subagentsDir(transcript)).catch(() => [])).filter((name) => SUBAGENT.test(name)).length
}

/** The subagents of the Claude session whose transcript is `transcript`. */
export async function subagents(transcript: string): Promise<Subagent[]> {
  const dir = subagentsDir(transcript)
  const names = (await fsp.readdir(dir).catch(() => [])).filter((name) => SUBAGENT.test(name)).sort()
  return Promise.all(
    names.map(async (name) => {
      const id = SUBAGENT.exec(name)![1]!
      const meta = parse(await fsp.readFile(path.join(dir, `agent-${id}.meta.json`), 'utf8').catch(() => ''))
      const model = typeof meta?.model === 'string' ? text(meta.model) : null
      return { id, path: path.join(dir, name), description: text(meta?.description), agent_type: text(meta?.agentType), tool_use: text(meta?.toolUseId), model }
    })
  )
}

/** Lines of a transcript with something in them. */
const ALL: Marks = { any: ['{'] }

/** All that was said and done in the conversation of a subagent, as a chat has it. */
export async function subagentChat(file: string): Promise<ChatEntry[]> {
  const chat = new Chat()
  const out = new Emit()
  const times = new Map<number, number>()
  await scanLines(file, 0, ALL, (line) => {
    const v = parse(line)
    if (!v) return
    const before = chat.entries().at(-1)?.seq
    claude.anyRecord(v, out)
    chat.apply(out.takeOps())
    const last = chat.entries().at(-1)?.seq
    if (last !== undefined && last !== before) times.set(last, Date.parse(text(v.timestamp)))
  }).catch(() => 0)
  // What one record adds has one time: that of its last entry.
  let at = 0
  return chat.entries().toReversed().map((entry) => ({ ...entry, ts: (at = times.get(entry.seq) || at) || entry.ts })).reverse()
}

/** What the next agent is told besides what was said. */
export interface Handoff {
  cwd: string
  branch: string | null
  plan: readonly PlanStep[] | null
  /** The files with changes that are not committed. */
  files: readonly string[]
  /** The file with the whole conversation, for what is left out. */
  whole: string
}

const MOST_FILES = 40
const MOST_STEPS = 30
const LONGEST_TURN = 1500

/**
 * The prompt that hands a conversation over to another agent, at most `max` characters: where it ran, the first request, the plan, the
 * changed files and the latest turns. It says how much is left out and where all of it is.
 */
export function handoffPrompt({ cwd, branch, plan, files, whole }: Handoff, turns: readonly Turn[], max: number): string {
  const first = turns.find((turn) => turn.user)
  const head = [
    'You are taking over a coding session from another agent. Continue the work from where it stopped.\n',
    `Folder: ${cwd}`,
    ...(branch === null ? [] : [`Branch: ${branch}`]),
    ...(first ? [`\nOriginal request:\n${clip(first.text.trim(), Math.floor(max / 4))}`] : []),
    ...section('Plan', plan ?? [], MOST_STEPS, stepLine),
    ...section('Changed files, not committed', files, MOST_FILES, (file) => `- ${file}`),
    '\nRecent conversation (oldest first):\n'
  ].join('\n')
  const end = '\nCheck the current state of the files before you change anything, then carry on with what is left.'
  const leftOut = (n: number): string =>
    `\nLeft out here: ${n} earlier message${n === 1 ? '' : 's'}, and the rest of long ones. ` +
    `The whole conversation is in ${whole} (it is long: read only what you need).\n`
  const room = max - head.length - end.length
  const all = latestTurns(turns, room, LONGEST_TURN)
  if (all.shown === turns.length && turns.every(({ text }) => text.trim().length <= LONGEST_TURN)) return head + all.text + end
  const latest = latestTurns(turns, room - leftOut(turns.length).length, LONGEST_TURN)
  return head + latest.text + leftOut(turns.length - latest.shown) + end
}

const stepLine = ({ text, status }: PlanStep): string =>
  `- [${status === 'completed' ? 'x' : ' '}] ${clip(text, 160)}${status === 'in_progress' ? ' (in progress)' : ''}`

function section<T>(title: string, all: readonly T[], most: number, line: (one: T) => string): string[] {
  if (all.length === 0) return []
  return [`\n${title}:`, ...all.slice(0, most).map(line), ...(all.length > most ? [`- and ${all.length - most} more`] : [])]
}

/** The latest turns that fit in `max` characters, oldest first, each cut to `each`, and how many those are. */
export function latestTurns(turns: readonly Turn[], max: number, each: number): { text: string; shown: number } {
  let text = ''
  let shown = 0
  for (const turn of turns.toReversed()) {
    const entry = `\n[${turn.user ? 'User' : 'Agent'}]\n${clip(turn.text.trim(), each)}\n`
    if (text.length + entry.length > max) break
    text = entry + text
    shown++
  }
  return { text, shown }
}
