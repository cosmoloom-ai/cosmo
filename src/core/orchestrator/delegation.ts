import * as bus from '../bus'
import { AppConfig } from '../config'
import { headCommit } from '../git'
import { tf } from '../i18n'
import { AgentKind, detect, Effort, models } from '../providers'
import { Seat } from '../seat'
import { Team } from '../teams'
import type { MemberSeat } from '../../shared/teams'
import { agentByName } from './agent_name'
import { amount } from './budget'
import { JoinedChecks } from './joined_checks'
import type { Launcher } from './launch'
import { heldBy, leftRunning } from './left_running'
import type { Lifecycle } from './lifecycle'
import type { Mail } from './mail'
import { since, type Run } from './run'
import type { Sessions } from './sessions'
import { latestOf, LIMIT_SETTLES_MS, Successors } from './successor'
import { partOf } from './teamwork'
import { sinceAsked } from './turns'
import { RunSpec, type RunState } from './types'
import { type Touched, touchedBy } from './work_log'

/** Work that an agent hands to another one. What it leaves open is as in its own session. */
export interface Order {
  task: string
  title: string | null
  /** The member of the team it is for. What it leaves open is as that member is set up. */
  to: string | null
  agent: string | null
  model: string | null
  effort: string | null
  /** In a git worktree and branch of its own, from the last commit where the one that asks works. */
  worktree: boolean
  /** Work that has to be done before this begins, by id or title: its answers come with the task. */
  after: string[]
}

/** What an agent sees of work it handed over. */
export interface HandedOver {
  id: string
  title: string
  role: string | null
  agent: AgentKind
  model: string
  state: RunState
  folder: string
  branch: string | null
  /** The titles of what has to be done before it begins. */
  after: string[]
}

/** How work ended. */
export interface Answer {
  ok: boolean
  text: string
}

/** Characters of an answer that go to the one that waits for it; the rest is there to read. */
const ANSWER_CHARS = 12_000
/** Of the answers that a task begins with, and the files listed with an answer. */
const EARLIER_CHARS = 4000
const FILES_LISTED = 15
const TITLE_CHARS = 60
/** Names listed when one is not known. */
const NAMES = 40
/** Lines of the screen that stand for the answer of an agent without a record of what it says. */
const SCREEN_LINES = 25

const OWN_WORKTREE = 'You work in a git worktree and branch of your own. Commit your work there when it is done.'

/**
 * Agents hand work to other agents: each piece is a session of its own, which the user can open and talk to. The one that asked ends its
 * turn and is given all answers in one message once nobody works for it any more. So it starts one turn for them and not one for each.
 */
export class Delegation {
  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher,
    private readonly lifecycle: Lifecycle,
    private readonly mail: Mail
  ) {
    this.checks = new JoinedChecks(sessions)
    this.successors = new Successors(sessions, launcher)
    launcher.follows = { mayBegin: (run) => this.mayBegin(run), begins: (run) => this.begins(run) }
  }

  private readonly checks: JoinedChecks
  private readonly successors: Successors
  /** Answers on their way: the files they changed are looked up. */
  private readonly answering = new Set<string>()
  /** Those whose parts are being checked together, before the answers go to them. */
  private readonly joining = new Map<string, AbortController>()

  /** Start a session with a piece of the work of `from`. Throws what its agent did wrong, in words it can act on. */
  async start(from: Run, order: Order): Promise<Run> {
    if (from.info.parent !== null) throw new Error('This work was handed to you: do it yourself, and end with what the one that asked has to know.')
    const task = order.task.trim()
    if (!task) throw new Error('`task` is empty')
    const member = order.to?.trim() ? Team.member(Team.find(this.sessions.config.teams, from.spec.team), order.to) : null
    const seat = this.seat(from, order, member?.seat ?? null)
    const after = order.after.map((name) => this.helper(from, name).id)
    // A member that always has a worktree does without where there is no git.
    const apart = order.worktree || (member?.worktree === true && (await headCommit(from.info.cwd)) !== null)
    const place = apart ? ({ placement: 'worktree', base: await lastCommit(from.info.cwd) } as const) : ({ placement: 'main', cwd: from.info.cwd } as const)
    const title = [...(order.title?.trim() || task.split('\n', 1)[0]!)].slice(0, TITLE_CHARS).join('').trim()
    const prompt = apart ? `${task}\n\n${OWN_WORKTREE}` : task
    const max_tokens = member?.max_tokens || this.sessions.config.helper_max_tokens
    const run = this.launcher.start({ ...RunSpec.default(), title, prompt, seat, parent: from.id, after, max_tokens, ...(member && { role: member.role, part: partOf(member), looks: member.looks }), ...place }, (helper) => {
      Object.assign(helper, { owes: true, renamed: true, asked: true })
    })
    this.sessions.say(from, { type: 'task', id: run.id, title, agent: seat.agent })
    this.sessions.wake(from)
    return run
  }

  /** More for a session that `from` started: into the turn it is in, or as its next one. */
  send(from: Run, id: string, text: string): Run {
    const run = this.helper(from, id)
    this.mail.compose(run, text, true)
    run.owes = true
    this.sessions.save(run)
    this.sessions.wake(from)
    return run
  }

  stop(from: Run, id: string): Run {
    const run = this.helper(from, id)
    this.lifecycle.stop(run)
    return run
  }

  /** What a session that `from` started does, and its answer once it has one: that is not sent again then. */
  read(from: Run, id: string): HandedOver & { answer: string | null } {
    const run = this.helper(from, id)
    const standing = standingOf(this.sessions, run)
    const answer = typeof standing === 'object' ? standing.text : null
    if (answer !== null && run.owes) {
      run.owes = false
      this.sessions.save(run)
      this.sessions.wake(from)
    }
    return { ...this.seen(run), answer }
  }

  list = (from: Run): HandedOver[] => this.sessions.children(from).map((run) => this.seen(run))

  /** Give `run` the answers it waits for, when its own turn is over and nobody works for it any more. */
  look(run: Run): void {
    for (const helper of owing(this.sessions, run)) this.successors.look(helper)
    this.giveUp(run)
    const found = this.answersFor(run)
    // Somebody works in the folder again, or nobody is there to hear of it.
    if (found.length === 0) return this.joining.get(run.id)?.abort()
    if (this.joining.has(run.id)) return
    const done = found.filter(({ standing }) => typeof standing === 'object')
    const allWell = done.every(({ standing }) => (standing as Answer).ok)
    if (allWell && this.checks.wanted(run, done.map(({ helper }) => helper).filter(hasChanges))) void this.join(run)
    else this.answerAll(run, found)
  }

  /** The ones that owe `run` an answer, once none of them is at work and its own turn is over; else none. */
  private answersFor(run: Run): { helper: Run; standing: ReturnType<typeof standingOf> }[] {
    const { state } = run.info
    if (state === 'working' || state === 'waiting' || state === 'queued') return []
    const found = owing(this.sessions, run).map((helper) => ({ helper, standing: this.successors.isLooking(helper) ? 'at_work' as const : standingOf(this.sessions, helper) }))
    return found.some(({ standing }) => standing === 'at_work') ? [] : found
  }

  /** Check the parts together, then give `run` the answers with what came of that. */
  private async join(run: Run): Promise<void> {
    const job = new AbortController()
    this.joining.set(run.id, job)
    const message = await this.checks.run(run, job.signal)
    this.joining.delete(run.id)
    if (this.sessions.closed || !this.sessions.get(run.id)) return
    const found = this.answersFor(run)
    // Given up: it comes here again when they rest.
    if (found.length === 0) return
    if (job.signal.aborted) return this.look(run)
    if (message) this.sessions.deliver(run, message)
    this.answerAll(run, found)
  }

  /** Cosmo quits: what is checked now is checked again by the next one. */
  close(): void {
    for (const job of this.joining.values()) job.abort()
  }

  private answerAll(run: Run, found: ReturnType<Delegation['answersFor']>): void {
    for (const { helper, standing } of found) {
      if (typeof standing !== 'object') continue
      const asked = { ...bus.Envelope.new_('done', helper.info.title, ''), from_run: helper.id, failed: !standing.ok }
      // One that has files to tell of is looked at first; all answers go together.
      if (!hasChanges(helper)) this.deliver(run, helper, { ...asked, body: this.bodyOf(helper, standing, []) })
      else if (!this.answering.has(helper.id)) void this.answer(run, helper, standing, asked)
    }
  }

  private async answer(run: Run, helper: Run, standing: Answer, asked: bus.Envelope): Promise<void> {
    this.answering.add(helper.id)
    const files = await touchedBy(helper).catch(() => [])
    this.answering.delete(helper.id)
    if (!this.sessions.closed && helper.owes) this.deliver(run, helper, { ...asked, body: this.bodyOf(helper, standing, files) })
  }

  /** An answer with whose it is and where the work is: the one that gets it need not look for that. */
  private bodyOf(run: Run, { text }: Answer, files: readonly Touched[]): string {
    const { id, spec, info } = run
    const left = info.state === 'idle' ? leftRunning(run) : []
    const lines = ({ path, added, removed }: Touched): string => (added === null ? path : `${path} (+${added} −${removed})`)
    const list = files.slice(0, FILES_LISTED).map(lines).join(', ') + (files.length > FILES_LISTED ? ` and ${files.length - FILES_LISTED} more` : '')
    const first = spec.continues === null ? null : this.sessions.get(spec.continues)
    return [
      ...(first ? [`${AgentKind.label(first.info.agent)} began this (task ${first.id}) and stopped on its usage limit; Cosmo had ${AgentKind.label(info.agent)} finish it (task ${id}).`] : []),
      shortened(text),
      ...(left.length > 0 ? [`It left this running: ${left.join(', ')}`] : []),
      ...(spec.placement === 'worktree' && info.branch ? [`Its work is in the branch ${info.branch}, in ${info.cwd}`] : []),
      ...(files.length > 0 ? [`Files it changed: ${list}`] : [])
    ].join('\n\n')
  }

  private deliver(run: Run, helper: Run, message: bus.Envelope): void {
    helper.owes = false
    this.sessions.save(helper)
    this.sessions.deliver(run, message)
  }

  // ---- one after another ----

  /** The work that `run` follows; what was removed meanwhile is waited for no more. */
  private before = (run: Run): Run[] => run.spec.after.map((id) => this.sessions.get(id)).filter((one) => one !== null).map((one) => latestOf(this.sessions, one))

  /** Whether everything a queued session follows is done. */
  private mayBegin(run: Run): boolean {
    return this.before(run).every((one) => {
      const standing = standingOf(this.sessions, one)
      return typeof standing === 'object' && standing.ok
    })
  }

  /** What it follows is done: it begins with those answers, and where their work is. */
  private async begins(run: Run): Promise<string> {
    const before = this.before(run)
    const branches = before.filter(({ spec, info }) => spec.placement === 'worktree' && info.branch !== null)
    // In a branch of its own it goes on from the work it follows; from several of them it has to join them itself.
    if (run.spec.placement === 'worktree' && branches.length === 1) run.spec.base = branches[0]!.info.branch
    const told = await Promise.all(before.map(async (one) => {
      const standing = standingOf(this.sessions, one) as Answer
      return `<cosmo from="${one.info.title}" kind="done">\n${this.bodyOf(one, { ...standing, text: shortened(standing.text, EARLIER_CHARS) }, await touchedBy(one).catch(() => []))}\n</cosmo>`
    }))
    return `${told.length === 0 ? '' : `\n\nWhat this builds on is done:\n${told.join('\n')}`}${await this.successors.told(run)}`
  }

  /** What follows work that was not done cannot begin. */
  private giveUp(from: Run): void {
    for (const run of this.sessions.children(from)) {
      if (run.info.state !== 'queued' || run.proc.launched || run.spec.after.length === 0) continue
      const missing = this.before(run).find((one) => {
        const standing = standingOf(this.sessions, one)
        return typeof standing === 'object' && !standing.ok
      })
      if (!missing) continue
      this.sessions.say(run, { type: 'error', text: tf('chat.not_begun', { title: missing.info.title }) })
      this.sessions.setState(run, 'failed')
    }
  }

  private seen({ info, spec }: Run): HandedOver {
    const after = info.state === 'queued' ? spec.after.map((id) => this.sessions.get(id)?.info.title ?? id) : []
    return { id: info.id, title: info.title, role: info.role, agent: info.agent, model: info.model, state: info.state, folder: info.cwd, branch: info.branch, after }
  }

  /** The same for every session. */
  apply(): void {
    const waiting = new Set<string>()
    for (const { owes, info } of this.sessions.runs.values()) if (owes && info.parent !== null) waiting.add(info.parent)
    for (const id of waiting) {
      const run = this.sessions.get(id)
      if (run) this.look(run)
    }
  }

  private helper(from: Run, id: string): Run {
    const run = this.sessions.get(id)
    if (run?.info.parent === from.id) return latestOf(this.sessions, run)
    // Tasks that are handed over at once know each other by their titles only.
    const named = this.sessions.children(from).filter(({ info }) => info.title.toLowerCase() === id.trim().toLowerCase())
    if (named.length > 0) return named.reduce((a, b) => (b.info.started >= a.info.started ? b : a))
    const known = this.sessions.children(from).map(({ info }) => `${info.id} (${info.title})`)
    throw new Error(`You started no task \`${id}\`. ${known.length > 0 ? `There is ${known.join(', ')}.` : 'There is none.'}`)
  }

  /** The agent as the order says, else as the member is set up, else as in the session of `from`. It may do what that one may, and no more. */
  private seat(from: Run, order: Order, member: MemberSeat | null): Seat {
    const { config } = this.sessions
    const own = member ? asIn(from.spec.seat, member) : from.spec.seat
    const agent = order.agent?.trim() ? agentFor(config, order.agent) : own.agent
    const settings = AppConfig.provider(config, agent)
    const isSame = agent === own.agent
    const model = order.model?.trim() ? modelFor(settings, order.model.trim()) : isSame ? own.model : 'default'
    const effort = order.effort?.trim() ? effortFor(settings, model, order.effort.trim()) : isSame && model === own.model ? own.effort : 'default'
    return { agent, model, effort, permission: from.info.permission }
  }
}

/** A member that leaves its model open works with the lead's when it is the same agent. */
const asIn = (lead: Seat, member: MemberSeat): MemberSeat => (member.agent === lead.agent && member.model === 'default' ? { ...member, model: lead.model, effort: member.effort === 'default' ? lead.effort : member.effort } : member)

type ProviderSettings = ReturnType<typeof AppConfig.provider>

function agentFor(config: AppConfig, name: string): AgentKind {
  const can = (kind: AgentKind): boolean => detect.installed(kind) !== false && !AppConfig.provider(config, kind).disabled
  const agent = agentByName(name)
  if (agent && can(agent)) return agent
  const here = detect.listed().filter((kind) => detect.installed(kind) && can(kind))
  throw new Error(`No agent \`${name}\` here. ${here.length > 0 ? `There is ${here.join(', ')}.` : ''}`.trim())
}

/** A model by its id or name, or a part of it that only one has. An agent that lists none takes any. */
function modelFor(settings: ProviderSettings, name: string): string {
  const all = models.modelChoices(settings)
  const word = name.toLowerCase()
  if (all.length === 0 || word === 'default') return word === 'default' ? 'default' : name
  const same = all.find(({ id, label }) => id.toLowerCase() === word || label.toLowerCase() === word)
  const like = all.filter(({ id, label }) => id.toLowerCase().includes(word) || label.toLowerCase().includes(word))
  const found = same ?? (like.length === 1 ? like[0] : undefined)
  if (found) return found.id
  throw new Error(`${AgentKind.label(settings.kind)} has no model \`${name}\`. It has ${(like.length > 0 ? like : all).slice(0, NAMES).map(({ id }) => id).join(', ')}.`)
}

function effortFor(settings: ProviderSettings, model: string, name: string): Effort {
  const all = models.effortChoices(settings, model)
  const level = Effort.fromLevel(name)
  // One that knows no levels works as it does.
  if (all.length === 0 || level === null) return 'default'
  if (all.includes(level)) return level
  throw new Error(`No effort \`${name}\` for this model. It has ${all.join(', ')}.`)
}

/** Work starts from what is committed: what is only in the folder would be missing without a word. */
async function lastCommit(folder: string): Promise<string> {
  const commit = await headCommit(folder)
  if (commit === null) throw new Error('A worktree needs a commit to start from, and there is none here. Commit first, or leave out `worktree`.')
  return commit
}

/** Whether there are files to look up. */
const hasChanges = (run: Run): boolean => (run.spec.placement === 'worktree' && run.spec.base !== null) || [...sinceAsked(run)].some(({ type }) => type === 'diff')

const owing = (sessions: Sessions, run: Run): Run[] => sessions.children(run).filter((helper) => helper.owes)

/** Whether `run` waits for others, its agent's own helpers and commands too; their titles are shown with it. An answer it was not given yet counts. */
export function waitsForHelpers(sessions: Sessions, run: Run): boolean {
  const others = run.checking.length > 0 ? run.checking : owing(sessions, run).filter((helper) => standingOf(sessions, helper) !== 'rests').map((helper) => helper.info.title)
  const titles = [...others, ...run.ownHelpers, ...heldBy(run)]
  if (titles.join('\n') !== run.info.waiting_for.join('\n')) {
    run.info.waiting_for = titles
    sessions.show(run)
  }
  return titles.length > 0
}

/** Where a session is with what it was asked. `rests`: the user interrupted it, or it comes back by itself; nobody waits for it now. */
export function standingOf(sessions: Sessions, run: Run): 'at_work' | 'rests' | Answer {
  const { info, chat, limit, proc } = run
  if (run.busy) return 'at_work'
  if (limit !== null) {
    if (info.limit_reset !== null || since(proc.state_since) < LIMIT_SETTLES_MS) return 'at_work'
    return { ok: false, text: lastError(run) ?? 'It stopped on a usage limit.' }
  }
  if (info.state === 'idle') {
    if (chat.cutShort() && run.stopped_at !== null) return { ok: false, text: `Cosmo ended its turn at its limit of ${amount(run.spec.max_tokens)} tokens: it is not finished. With \`task_send\` it goes on with as many again; or finish the rest yourself.\nWhat it said last: ${lastWords(run)}` }
    if (chat.cutShort()) {
      const error = lastError(run)
      return error === null ? 'rests' : { ok: false, text: error }
    }
    // What waits for it begins its next turn.
    return chat.queued().length > 0 || bus.hasUnread(sessions.ws.store, run.id) ? 'at_work' : { ok: true, text: lastWords(run) }
  }
  if (run.interrupted || info.hibernated) return 'rests'
  if (info.state === 'stopped') return { ok: false, text: 'The user stopped it.' }
  return info.state === 'done' ? { ok: true, text: lastWords(run) } : { ok: false, text: lastError(run) ?? 'Its program ended.' }
}

function lastError(run: Run): string | null {
  for (const item of sinceAsked(run)) if (item.type === 'error') return item.text
  return null
}

function lastWords(run: Run): string {
  for (const item of sinceAsked(run)) if (item.type === 'agent_text' && item.text.trim()) return item.text.trim()
  const screen = run.info.chat_source === 'terminal' ? (run.proc.term?.lines() ?? run.log).filter((line) => line.trim()).slice(-SCREEN_LINES).join('\n') : ''
  return screen || 'It ended without a word.'
}

const shortened = (text: string, most = ANSWER_CHARS): string => (text.length <= most ? text : `${text.slice(0, most)}\n… (cut here: task_read has all of it)`)
