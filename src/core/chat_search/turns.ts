import type { DatabaseSync } from 'node:sqlite'
import { RunSpec } from '../orchestrator/types'
import * as claude from '../session/claude'
import * as codex from '../session/codex'
import { parse } from '../session/json'
import { scanLines } from '../session/scan_lines'
import type { SessionFile } from '../session/session_files'
import type { SessionSummary } from '../session/session_list'
import { type Turn, turnOf } from '../session/turns'
import { clip, oneLine } from '../session/types'
import { fields, num, optStr, str } from '../util/fields'

/** Characters of one turn that are looked through: more is a file somebody pasted. */
const LONGEST = 100_000

/** What was said, turn by turn. */
export class Turns {
  readonly all: Turn[] = []
  private reply: string[] = []

  add({ user, text }: Turn): void {
    if (!user) return void this.reply.push(text)
    this.endReply()
    this.all.push({ user, text: clip(text, LONGEST) })
  }

  endReply(): void {
    if (this.reply.length > 0) this.all.push({ user: false, text: clip(this.reply.join('\n\n'), LONGEST) })
    this.reply = []
  }
}

/** What an agent's record says from the byte `from` on, and where the next look begins. */
export async function readRecord({ path, agent }: SessionFile, from: number): Promise<{ turns: Turn[]; end: number }> {
  const turns = new Turns()
  const end = await scanLines(path, from, agent === 'claude' ? claude.TURNS : codex.TURNS, (line) => {
    const v = parse(line)
    const turn = v && turnOf(v, agent)
    if (turn) turns.add(turn)
    // Claude writes one reply as many records, Codex each as a whole.
    if (agent === 'codex') turns.endReply()
  })
  turns.endReply()
  return { turns: turns.all, end }
}

/** A session as it lies in the database of a project. */
export interface KeptRow {
  no: number
  id: string
  written: number
  record: string
}

/** What was said in a session that Cosmo keeps. Tools and reasoning are left out, as in the records of the agents. */
export function readKept(db: DatabaseSync, { no, id, written, record }: KeptRow, path: string): { turns: Turn[]; about: SessionSummary | null } {
  const turns = new Turns()
  const items = db.prepare("SELECT json_extract(item, '$.type') AS type, json_extract(item, '$.text') AS text FROM entries WHERE session = ? AND type IN ('user_message', 'agent_text', 'message') ORDER BY seq")
  for (const row of items.iterate(no) as Iterable<{ type: string; text: unknown }>) if (typeof row.text === 'string') turns.add({ user: row.type === 'user_message', text: row.text })
  turns.endReply()
  const prompts = turns.all.filter(({ user }) => user).map(({ text }) => clip(text, 2000))
  const f = fields(JSON.parse(record))
  const { title, seat } = RunSpec.from(f.spec)
  const about = turns.all.length === 0 ? null : {
    agent: seat.agent, id, path, cwd: str(f.cwd, ''), branch: optStr(f.branch), model: seat.model || null, title: oneLine(title || (prompts[0] ?? ''), 120),
    first_prompt: prompts[0] ?? '', last_prompt: prompts.at(-1) ?? '', created: num(f.started, 0), updated: Math.floor(written / 1000), subagents: 0
  }
  return { turns: turns.all, about }
}
