import fs from 'node:fs'
import { AppConfig } from '../core/config'
import { CallError } from '../core/control'
import { call } from './app'
import { Usage } from './command'
import { pad, type Context, type Words } from './context'
import { pathOf } from './paths'

// Looking at this computer: its set-up, listening ports and the agents' past sessions.

const MARKS = { pass: 'ok  ', warn: 'warn', fail: 'FAIL' }

export async function doctor(c: Context): Promise<void> {
  const { run } = await import('../core/doctor')
  const checks = await run(fs.existsSync(c.root) ? c.root : null, AppConfig.load())
  c.answer(checks, () => {
    for (const check of checks) {
      c.say(`[${MARKS[check.level]}] ${check.message}`)
      if (check.fix) c.say(`       ${check.fix}`)
    }
  })
  if (checks.some((check) => check.level === 'fail')) throw new Error('some checks failed')
}

interface Port {
  port: number
  address: string
  pid: number | null
  process: string
  owner?: string
}

/** The workspace's listening ports; without the app the workspace's folders are matched here. */
export async function ports(c: Context, a: { all: boolean }): Promise<void> {
  let rows: Port[]
  try {
    rows = await call(c, 'ports.list', { all: a.all })
  } catch (e) {
    if (!(e instanceof CallError)) throw e
    rows = await portsHere(c, a.all)
  }
  c.answer(rows, () => {
    if (rows.length === 0) c.say('No listening ports.')
    for (const p of rows) {
      c.say(`${`${p.port}`.padStart(5)}  ${pad(p.address, 15)}  pid ${pad(p.pid ?? '-', 7)} ${pad(p.process, 18)} ${p.owner ?? ''}`.trimEnd())
    }
  })
}

async function portsHere(c: Context, all: boolean): Promise<Port[]> {
  const [ports, worktrees] = await Promise.all([import('../core/ports'), import('../core/worktrees')])
  if (all) return ports.listeners()
  const [listening, others] = await Promise.all([ports.listeners(), worktrees.list(c.root)])
  return ports.attribute(listening, [c.root, ...others.map((w) => w.path)])
}

const UNITS: Record<string, number> = { w: 7 * 86_400, d: 86_400, h: 3600, m: 60 }

/** `7d`, `24h`, `30m`, `2w` or `3` (days) in seconds; null for anything else. */
export function sinceSecs(text: string): number | null {
  const [, count, unit = 'd'] = /^\s*(\d+)\s*([wdhm])?\s*$/i.exec(text) ?? []
  return count === undefined ? null : Number(count) * UNITS[unit.toLowerCase()]!
}

interface Search extends Words {
  agent: string | null
  since: string | null
  folder: string | null
  limit: number | null
}

/** Searches what was said to agents and by them: in their own records, and in the sessions of this project. */
export async function search(c: Context, a: Search): Promise<void> {
  const [{ now }, { Roots }, { searchChats }, { agentByName }] = await Promise.all([import('../core/model'), import('../core/session/history'), import('../core/chat_search'), import('../core/orchestrator/agent_name')])
  const agent = a.agent === null ? null : agentByName(a.agent)
  if (a.agent !== null && agent === null) throw new Usage(`unknown agent \`${a.agent}\` (see \`cosmo agent installed\`)`)
  const seconds = a.since === null ? null : sinceSecs(a.since)
  if (a.since !== null && seconds === null) throw new Usage(`bad --since \`${a.since}\`: like 7d, 24h or 3`)
  const { hits } = await searchChats({ roots: Roots.user(), projects: [c.root] }, {
    query: a.words.join(' '),
    agent,
    since: seconds === null ? null : now() - seconds,
    folder: a.folder === null ? null : pathOf(a.folder),
    limit: a.limit ?? 0
  })
  c.answer(hits, () => {
    if (hits.length === 0) c.say('No sessions match.')
    for (const { session, snippet, count } of hits) {
      c.say(`${session.agent}  ${session.id}  ${session.title}  ${session.cwd}`)
      c.say(`    ${snippet}${count > 1 ? `  (+${count - 1} more)` : ''}`)
    }
  })
}
