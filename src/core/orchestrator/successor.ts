import fs from 'node:fs'
import * as agentAuth from '../agent_auth'
import { AppConfig } from '../config'
import { isTrusted } from '../config/workspace_trust'
import { tf } from '../i18n'
import { now } from '../model'
import { AgentKind, detect } from '../providers'
import { carryText } from '../session/fork'
import { logWarn } from '../store'
import { Team } from '../teams'
import { reason } from '../util/paths'
import type { Launcher } from './launch'
import { carryFile } from './records'
import { type Limit, type Run, since } from './run'
import type { Sessions } from './sessions'
import { sinceAsked, turnsOf } from './turns'
import { touchedBy } from './work_log'

/** After a usage limit it is clear by then whether the session goes on with another account. */
export const LIMIT_SETTLES_MS = 5000
/** A limit that resets within this is waited for: an agent that takes over has to read everything first. */
const WAITS_SECS = 10 * 60
/** Characters of what the first agent said that the next one is told; and those that are there to read. */
const LAST_WORDS = 1500
const CARRIED_CHARS = 60_000
const FILES_TOLD = 30

/** The session that has the work of `run` now: itself, or the one that took it over last. */
export function latestOf(sessions: Sessions, run: Run): Run {
  const lead = sessions.get(run.info.parent)
  const others = lead ? sessions.children(lead) : []
  let latest = run
  // Each step uses up one: a record edited by hand could make a circle.
  for (const _ of others) latest = others.find(({ spec }) => spec.continues === latest.id) ?? latest
  return latest
}

/**
 * Work that was handed over and stopped on a usage limit goes on with another agent of this computer, in the same folder: the one that asked
 * neither waits for hours nor gets half of it.
 */
export class Successors {
  /** Helpers for which somebody is looked for. */
  private readonly looking = new Set<Run>()
  /** Limits for which there was nobody. */
  private readonly alone = new WeakSet<Limit>()

  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher
  ) {}

  isLooking = (helper: Run): boolean => this.looking.has(helper)

  /** Look at a session that owes an answer. */
  look(helper: Run): void {
    const { limit, info, proc } = helper
    const { config, ws, closed } = this.sessions
    if (limit === null || closed || !config.pass_on_after_limit || helper.busy || !helper.owes || this.looking.has(helper) || this.alone.has(limit)) return
    if (since(proc.state_since) < LIMIT_SETTLES_MS || (limit.resets_at !== null && limit.resets_at - now() < WAITS_SECS)) return
    // A file in the workspace says that there is work.
    if (helper.restored && !isTrusted(ws.root)) return
    this.looking.add(helper)
    void this.next(helper)
      .then((agent) => {
        // Its limit was reset meanwhile, or the user stopped it.
        if (this.sessions.closed || helper.limit !== limit || !helper.owes || helper.busy) return
        if (agent === null) this.alone.add(limit)
        else this.passOn(helper, agent)
      })
      .catch((e: unknown) => {
        this.alone.add(limit)
        logWarn(`nobody goes on with ${info.id}: ${reason(e)}`)
      })
      .finally(() => {
        this.looking.delete(helper)
        const lead = this.sessions.get(info.parent)
        if (lead) this.sessions.wake(lead)
      })
  }

  /** An agent that can go on now: the user's own choice first, then those of the team. */
  private async next(helper: Run): Promise<AgentKind | null> {
    const { config, runs } = this.sessions
    const limited = new Set([...runs.values()].flatMap(({ limit, info }) => (limit && (limit.resets_at ?? Infinity) > now() ? [info.agent] : [])))
    const team = Team.find(config.teams, this.sessions.get(helper.info.parent)?.spec.team ?? null)?.members.map(({ seat }) => seat?.agent) ?? []
    const rank = (kind: AgentKind): number => (kind === config.default_agent ? 0 : team.includes(kind) ? 1 : 2)
    const able = detect
      .listed()
      .filter((kind) => kind !== helper.info.agent && !limited.has(kind) && detect.installed(kind) && !AppConfig.provider(config, kind).disabled && AgentKind.spec(kind).connection)
      .sort((a, b) => rank(a) - rank(b))
    let perhaps: AgentKind | null = null
    for (const kind of able) {
      const { state } = agentAuth.cached(kind, null) ?? (await agentAuth.check(AppConfig.provider(config, kind), null))
      if (state === 'signed_in') return kind
      if (state === 'unknown') perhaps ??= kind
    }
    return perhaps
  }

  private passOn(helper: Run, agent: AgentKind): void {
    const { sessions } = this
    const { spec, info, chat } = helper
    const seat = { ...spec.seat, agent, model: 'default', effort: 'default' as const, permission: info.permission }
    const next = this.launcher.start({ ...spec, seat, cwd: info.cwd, continues: helper.id }, (one) => {
      Object.assign(one, { owes: true, renamed: true, asked: helper.asked })
      one.chat.push({ type: 'status', text: tf('chat.takes_over', { agent: AgentKind.label(info.agent) }) })
    })
    for (const text of chat.takeQueued()) next.chat.queue(text)
    helper.owes = false
    // It does not go on by itself as well when its limit resets.
    info.limit_reset = null
    sessions.note(helper, tf('chat.taken_over', { agent: AgentKind.label(agent) }))
    sessions.touch(helper)
    const lead = sessions.get(info.parent)
    if (lead) sessions.say(lead, { type: 'task', id: next.id, title: info.title, agent })
  }

  /** What the one that takes over is told with the task. */
  async told({ id, spec }: Run): Promise<string> {
    const before = spec.continues === null ? null : this.sessions.get(spec.continues)
    if (!before) return ''
    const files = (await touchedBy(before).catch(() => [])).map(({ path }) => path)
    const said = [...sinceAsked(before)].flatMap((item) => (item.type === 'agent_text' ? [item.text.trim()] : []))[0] ?? ''
    const file = carryFile(this.sessions.ws.store, id)
    fs.writeFileSync(file, carryText(before.info.title, turnsOf(before.chat.entries()), CARRIED_CHARS))
    return `\n\n<work_so_far>\n${[
      `${AgentKind.label(before.info.agent)} began this and stopped on its usage limit. Go on where it stopped instead of beginning again: what it did is in this folder.`,
      files.length > 0 ? `Files it changed: ${files.slice(0, FILES_TOLD).join(', ')}${files.length > FILES_TOLD ? ` and ${files.length - FILES_TOLD} more` : ''}` : 'It changed no files yet.',
      said && `What it said last: ${said.length > LAST_WORDS ? `…${said.slice(-LAST_WORDS)}` : said}`,
      `All it said, if you need it: ${file}`
    ].filter(Boolean).join('\n')}\n</work_so_far>`
  }
}
