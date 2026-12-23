import path from 'node:path'
import { now } from '../model'
import * as home from '../home'
import type { Emit } from './emit'
import { filled, items, seconds, text } from './json'
import type { Json } from './json'
import { errorLimit, stillHolds } from './limit_text'
import { FolderIndex, createdSince, firstThere, touchedFolders } from './locate'
import type { Created } from './locate'
import type { ReaderContext } from './reader'
import { TranscriptReader } from './transcript'
import type { TranscriptFormat } from './transcript'

// Antigravity CLI (`agy`) keeps a conversation in `brain/<id>/` and adds each step (a prompt, a response of the model, the
// result of one tool call) to a transcript there. Which folder it works in is only in `history.jsonl`.

export const antigravityReader = (ctx: ReaderContext): TranscriptReader =>
  new TranscriptReader(ctx, new Conversations(path.join(home.dir(), '.gemini', 'antigravity-cli')))

const LOGS = path.join('.system_generated', 'logs')
/** The same steps; the second with shortened output. */
const TRANSCRIPTS = ['transcript_full.jsonl', 'transcript.jsonl']

export class Conversations implements TranscriptFormat {
  private readonly brain: string
  private readonly history: FolderIndex

  constructor(home: string) {
    this.brain = path.join(home, 'brain')
    this.history = new FolderIndex(path.join(home, 'history.jsonl'), 'conversationId', 'workspace')
  }

  async recent(since: number): Promise<Created[]> {
    const logs = await touchedFolders(this.brain, since, LOGS)
    const files = await Promise.all(logs.map((dir) => this.transcriptIn(dir)))
    return (await Promise.all(files.map((file) => (file === null ? [] : createdSince(file, since))))).flat()
  }

  byId(session: string): Promise<string | null> {
    return this.transcriptIn(path.join(this.brain, session, LOGS))
  }

  private transcriptIn(logs: string): Promise<string | null> {
    return firstThere(TRANSCRIPTS.map((name) => path.join(logs, name)))
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    // brain/<id>/.system_generated/logs/<file>
    const session = path.basename(path.resolve(file, '../../..'))
    return { session, folder: await this.history.folderOf(session) }
  }

  record(step: Json, out: Emit): void {
    // A number, in some builds as text.
    const n = Number.parseInt(String(step.step_index), 10)
    if (Number.isNaN(n)) return
    const content = text(step.content)
    if (text(step.status) === 'ERROR' && outOfQuota(step, out)) return
    switch (`${text(step.source)} ${text(step.type)}`) {
      case 'USER_EXPLICIT USER_INPUT':
      case 'USER_EXPLICIT REQUEST':
      case 'USER USER_INPUT':
      case 'USER REQUEST':
        return out.prompt(`agy:${n}:u`, promptOf(content))
      case 'MODEL PLANNER_RESPONSE': {
        out.thought(`agy:${n}:th`, text(step.thinking))
        out.reply(`agy:${n}:t`, content)
        const calls = items(step.tool_calls)
        // The next steps hold the results, one for each call.
        calls.forEach((call, i) => out.call(`agy:${n + 1 + i}`, text(call.name) || 'tool', call.args))
        if (calls.length === 0 && content.trim()) out.signal({ kind: 'turn_ended' })
        return
      }
      case 'MODEL GENERIC': {
        const status = text(step.status)
        if (status === 'CANCELED') return out.result(`agy:${n}`, 'Canceled', false)
        const failure = status === 'ERROR' ? filled(step.error) : null
        return out.result(`agy:${n}`, failure ?? withoutTimes(content), status !== 'ERROR')
      }
    }
  }
}

/** A step that failed because the quota is used up. */
function outOfQuota(step: Json, out: Emit): boolean {
  const seen = seconds(step.created_at) ?? now()
  const limit = errorLimit(`${text(step.error)}\n${text(step.content)}`, seen)
  if (!limit || !stillHolds(limit, seen, now())) return false
  // The turn is over first; the limit then moves the session to another account or waits.
  out.signal({ kind: 'turn_ended' })
  out.signal({ kind: 'usage_limit', value: limit })
  return true
}

/** What the user typed: `agy` wraps it and adds the local time and the like. */
const promptOf = (content: string): string => /<USER_REQUEST>([^]*?)(?:<\/USER_REQUEST>(?![^]*<\/USER_REQUEST>)|$)/.exec(content)?.[1] ?? content

/** A tool's output without the header that says when it ran. */
const withoutTimes = (content: string): string => content.replace(/^(?:(?:Created|Completed) At:.*(?:\r?\n|$))+/, '').trim()
