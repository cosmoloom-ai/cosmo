import fs from 'node:fs'
import { AppConfig } from '../config'
import { isTrusted } from '../config/workspace_trust'
import { reasonText, t, tf } from '../i18n'
import * as missions from '../missions'
import type { MissionPart, Orchestrator, Report, RunInfo } from '../orchestrator'
import { RunSpec } from '../orchestrator'
import { activeSkills } from '../plugins'
import type { Tokens } from '../session/usage_ledger'
import { limiter } from '../util/async'
import { logWarn } from '../store'
import { Emitter } from '../util/emitter'
import { reason } from '../util/paths'
import * as worktrees from '../worktrees'
import * as git from '../git'
import { begin } from './begin'
import { brief, goOn, PICKED_UP, reminder, reviewBrief } from './brief'
import type { Attempt, CheckResult, Mission, Step } from './mission'
import { Planner } from './planner'
import * as progress from './progress'
import * as repo from './repo'

/** An agent whose turn is over for this long without a report is asked for one: it may be about to go on by itself. */
const SILENT_MS = 45_000

interface Events {
  /** Something about a mission changed: a step, a session's place, its tokens. */
  change: { id: string }
  /** Something waits for the user that did not before. */
  asks: { id: string; question: progress.Question }
  /** All its steps are merged, or the user ended it. */
  over: { id: string }
}

/**
 * Carries missions out with the agents of a workspace. All it knows is in the missions' files: it asks `progress` what is to be done, does
 * it, and puts down what came of it. So after a crash it simply goes on; what must not happen twice (starting an agent, telling it
 * something) it looks for before it does it.
 *
 * Nothing begins in a folder the user does not trust: a mission is a file there, and could have come with the repository.
 */
export class MissionDriver extends Emitter<Events> {
  /** What is being done now, by attempt and kind. */
  private readonly doing = new Map<string, AbortController>()
  /** Since when a session of a mission is idle. */
  private readonly idle = new Map<string, number>()
  /** What was told about each mission, so that the user hears everything once. */
  private readonly told = new Map<string, { asks: Set<string>; state: Mission['state'] }>()
  /** Attempts found with a message for their agent: it may have got it just before Cosmo ended. */
  private readonly unsure = new Set<string>()
  /** The mission's branch is made once, also when two steps begin at the same moment. */
  private readonly oneAtATime = limiter(1)
  private readonly planner: Planner
  private readonly stops: (() => void)[] = []
  private closed = false

  constructor(private readonly agents: Orchestrator, private config: AppConfig, private readonly silentMs = SILENT_MS) {
    super()
    this.planner = new Planner(agents)
    this.stops.push(
      agents.on('report', ({ id, ...report }) => this.heard(id, report)),
      agents.on('ended', ({ id, state, reported }) => void this.ended(id, state, reported)),
      agents.on('run', ({ id }) => this.moved(id)),
      agents.workspace.events.on('change', ({ domain }) => {
        // The `cosmo` command, a planning agent, or an editor.
        if (domain === 'missions') for (const { id } of this.all()) this.go(id)
      })
    )
    for (const mission of this.all()) {
      this.told.set(mission.id, { asks: new Set(progress.questions(mission).map(keyOf)), state: mission.state })
      for (const attempt of attemptsOf(mission)) if (attempt.message !== null) this.unsure.add(attempt.id)
      if (mission.state === 'running' || mission.state === 'paused') this.catchUp(mission)
    }
  }

  /** The user trusts the folder now, or came back: what waited begins. */
  goOn(): void {
    for (const { id } of this.all()) this.go(id)
  }

  /** Stops working; the agents' sessions belong to the orchestrator. What was going on is begun again next time. */
  close(): void {
    this.closed = true
    for (const stop of this.stops) stop()
    for (const job of this.doing.values()) job.abort()
  }

  setConfig(config: AppConfig): void {
    this.config = config
  }

  get store() {
    return this.agents.workspace.store
  }

  all(): Mission[] {
    return missions.load(this.store)
  }

  // ---- what the user does -----------------------------------------------------------

  /** Has an agent write the plan. */
  plan(id: string): string {
    const mission = this.need(id)
    if (mission.state !== 'plan') throw new Error(t('mission.begun'))
    if (!isTrusted(this.agents.workspace.root)) throw new Error(t('mission.not_trusted'))
    const run = this.planner.start(mission)
    this.edit(id, (now) => void Object.assign(now, { planner: run, trouble: null }))
    return run
  }

  /** Yes to the plan: agents start. */
  async approve(id: string): Promise<void> {
    await begin(this.agents.workspace, id)
    this.emit('change', { id })
    this.go(id)
  }

  pause = (id: string): void => this.change(id, (mission) => progress.pause(mission, null))
  resume = (id: string): void => this.change(id, progress.resume)
  stop = (id: string): void => this.change(id, progress.stop)
  choose = (id: string, attempt: string): void => this.change(id, (mission) => {
    const found = need(mission, attempt)
    progress.choose(found.step, found.attempt)
  })
  askForChanges = (id: string, attempt: string, note: string): void => this.change(id, (mission) => progress.askForChanges(need(mission, attempt).attempt, note))
  retry = (id: string, step: string, note?: string, seats?: Step['seats']): void => this.change(id, (mission) => progress.retry(mission, needStep(mission, step), note, seats))
  drop = (id: string, step: string): void => this.change(id, (mission) => progress.drop(needStep(mission, step)))

  /** Brings what the mission made into the branch it started from. */
  async deliver(id: string): Promise<void> {
    const mission = this.need(id)
    if (mission.state !== 'done') throw new Error(t('mission.not_done'))
    await repo.deliver(this.agents.workspace.root, mission)
    this.edit(id, (now) => void (now.delivered = Math.floor(Date.now() / 1000)))
  }

  /** Takes a mission off the list, with its sessions and worktrees. Its branch stays when it has something nobody merged. */
  async remove(id: string): Promise<void> {
    const mission = this.need(id)
    if (mission.state === 'running' || mission.state === 'paused') this.stop(id)
    const sessions = this.sessionsOf(id)
    for (const { id: run } of sessions) this.agents.stop(run)
    // Its planner's, too. In the project's own folder nothing is cleared.
    for (const cwd of new Set([...attemptsOf(mission).map((attempt) => attempt.cwd), ...sessions.map((run) => run.cwd)])) if (cwd) await repo.clear(this.agents.workspace, cwd, true, cwd === this.agents.run(mission.planner ?? '')?.cwd)
    const place = await git.userAsked(() => worktrees.findBranch(this.agents.workspace.root, mission.branch))
    if (place && !place.is_main) await repo.clear(this.agents.workspace, place.path, true)
    for (const { id: run } of sessions) if (this.agents.run(run)) this.agents.remove(run)
    missions.remove(this.store, id)
    this.emit('change', { id })
  }

  // ---- going on ----------------------------------------------------------------------

  private need(id: string): Mission {
    const mission = missions.get(this.store, id)
    if (!mission) throw new Error(`no mission \`${id}\``)
    return mission
  }

  private edit<R>(id: string, change: (mission: Mission) => R): R {
    const result = missions.edit(this.store, id, change)
    this.emit('change', { id })
    return result
  }

  /** Puts something down, then does what follows from it. */
  private change(id: string, change: (mission: Mission) => void): void {
    this.edit(id, change)
    this.go(id)
  }

  /** Begins everything that is to be done now and is not being done yet. */
  private go(id: string): void {
    const mission = this.closed ? null : missions.get(this.store, id)
    if (!mission || !isTrusted(this.agents.workspace.root)) return
    // Closing what is left is still to be done.
    if (mission.state === 'stopped') for (const [key, job] of this.doing) if (key.startsWith(`${id} `) && !key.endsWith(' close')) job.abort()
    // Most changes ask for nothing: then the file stays as it is.
    const before = JSON.stringify(mission)
    let actions = progress.advance(mission)
    if (JSON.stringify(mission) !== before) actions = this.edit(id, progress.advance)
    const now = this.need(id)
    // The end of its planner's turn brings us back here.
    for (const { do: what, attempt } of actions) if (!(what === 'start' && attempt.by_planner && this.planner.isBusy(now))) this.begin(now, what, attempt)
    this.tell(now)
  }

  /** What waits for the user now and did not before, and that it is over. */
  private tell(mission: Mission): void {
    const { id, state } = mission
    const questions = progress.questions(mission)
    const before = this.told.get(id)
    this.told.set(id, { asks: new Set(questions.map(keyOf)), state })
    // Its planner has done its part, unless it goes on with a step.
    if (before?.state === 'plan' && state !== 'plan' && !attemptsOf(mission).some((attempt) => attempt.by_planner)) this.planner.letGo(mission)
    for (const question of questions) if (!before?.asks.has(keyOf(question))) this.emit('asks', { id, question })
    if (state === 'done' && before?.state !== 'done') this.emit('over', { id })
  }

  private begin(mission: Mission, what: progress.Action['do'], { id: attempt }: Attempt): void {
    const key = `${mission.id} ${attempt} ${what}`
    if (this.doing.has(key)) return
    const job = new AbortController()
    this.doing.set(key, job)
    void this.perform(mission.id, what, attempt, job.signal)
      .catch((e: unknown) => {
        if (job.signal.aborted) return
        logWarn(`mission ${mission.id}: ${what}: ${reason(e)}`)
        // What Cosmo itself could not do is no agent's fault: nothing is tried over and over, the user is told.
        if (missions.get(this.store, mission.id)?.state === 'running') this.edit(mission.id, (now) => progress.pause(now, tf(`mission.failed.${what}`, { error: reasonText(reason(e)) })))
      })
      .finally(() => {
        this.doing.delete(key)
        if (!job.signal.aborted) this.go(mission.id)
      })
  }

  private async perform(id: string, what: progress.Action['do'], attemptId: string, signal: AbortSignal): Promise<void> {
    const mission = this.need(id)
    const { step, attempt } = need(mission, attemptId)
    /** Puts down what came of it, on the mission as it is by then. */
    const put = (result: (now: Mission, step: Step, attempt: Attempt) => void): void => this.edit(id, (now) => {
      const found = need(now, attemptId)
      result(now, found.step, found.attempt)
    })
    switch (what) {
      case 'start': {
        await this.openBranch(mission)
        signal.throwIfAborted()
        if (attempt.by_planner && attempt.cwd === null) {
          const planner = await this.planner.goesOn(this.config, mission, attempt)
          if (planner) return put((now, step, attempt) => progress.takenOn(now, attempt, planner, goOn(mission, step, { ...attempt, branch: planner.branch })))
          this.planner.letGo(mission)
        }
        // An interrupted attempt goes on in its folder, with what is there.
        const place = attempt.cwd && fs.existsSync(attempt.cwd) ? { cwd: attempt.cwd } : { placement: 'worktree' as const, base: mission.branch }
        const lost = this.lost(mission, attempt, false)
        const run = lost ?? this.agents.start({
          ...RunSpec.default(), title: step.title, prompt: brief(mission, step, attempt), seat: attempt.seat, ...place, is_leader: true,
          mission: { id, attempt: attemptId, reviews: false }
        })
        put((_now, _step, attempt) => progress.started(attempt, run))
        if (lost) this.catchUpOn(id, need(this.need(id), attemptId).attempt)
        return
      }
      case 'tell': {
        const [run, message] = [attempt.run!, attempt.message!]
        this.agents.assign(run, step.title, { id, attempt: attemptId, reviews: false })
        if (!this.unsure.delete(attemptId) || !this.hasHeard(run, message)) this.agents.sendFromChat(run, message, false)
        return put((_now, _step, attempt) => progress.told(attempt))
      }
      case 'check': {
        const results = await this.check(mission, step, attempt, signal)
        const size = mission.review === 'large' ? await repo.changedLines(attempt.cwd!, mission.branch) : null
        return put((now, step, attempt) => progress.checked(now, step, attempt, results, size))
      }
      case 'review': {
        // It looks and runs, and writes nothing.
        const seat = { ...mission.reviewer!, permission: 'plan' as const }
        const lost = this.lost(mission, attempt, true)
        const run = lost ?? this.agents.start({
          ...RunSpec.default(), title: `${step.title}: review`, prompt: reviewBrief(mission, step, attempt, this.guideTo('cosmo-code-review')), seat, cwd: attempt.cwd, is_leader: true, mission: { id, attempt: attemptId, reviews: true }
        })
        put((_now, _step, attempt) => progress.reviewing(attempt, run))
        if (lost) this.catchUpOn(id, need(this.need(id), attemptId).attempt)
        return
      }
      case 'merge': {
        const kept = await repo.keepWork(attempt.cwd!, step.title)
        if (kept) return put((now, step, attempt) => progress.notMerged(now, step, attempt, `$ ${kept.command}\n${kept.output}`))
        const place = await this.openBranch(mission)
        const checks = mission.steps.filter((other) => other === step || other.attempts.some(({ phase }) => phase === 'merged')).flatMap((other) => other.checks)
        const result = await repo.merge(this.agents.workspace, place, attempt.branch!, step.title, [...new Set(checks)], signal)
        return put((now, step, attempt) => (result.ok ? progress.merged(attempt) : progress.notMerged(now, step, attempt, result.why)))
      }
      case 'close': {
        try {
          await this.count(id, attemptId)
          for (const run of [attempt.run, attempt.review_run]) if (run && this.agents.run(run)) this.agents.stop(run)
          // The merged work is in the mission's branch. The rest can still be looked at, until the mission goes.
          if (attempt.phase === 'merged' && attempt.cwd) await repo.clear(this.agents.workspace, attempt.cwd, false)
        } catch (e) {
          // It is over either way: a folder that could not be removed can be cleaned up like any other worktree.
          logWarn(`mission ${id}: ${reason(e)}`)
        }
        return put((_now, _step, attempt) => void (attempt.closed = true))
      }
    }
  }

  /** What a skill of the user's active plugins says, for an agent whose part it is. */
  private guideTo = (skill: string): string | null => activeSkills(this.store).find(({ name }) => name === skill)?.body ?? null

  private openBranch(mission: Mission): Promise<string> {
    return this.oneAtATime(async () => {
      const place = await repo.openBranch(this.agents.workspace, this.config, mission)
      if (this.need(mission.id).place !== place) this.edit(mission.id, (now) => void (now.place = place))
      return place
    })
  }

  /** The step's checks, after what every step owes: that its work is committed, and that there is some. */
  private async check(mission: Mission, step: Step, { cwd }: Attempt, signal: AbortSignal): Promise<CheckResult[]> {
    const kept = await repo.keepWork(cwd!, step.title)
    if (kept) return [kept]
    if (step.owns.length > 0 && !(await repo.hasWork(cwd!, mission.branch))) return [{ command: 'git diff', ok: false, output: 'Nothing is changed in your worktree.' }]
    return repo.runChecks(this.agents.workspace.root, cwd!, step.checks, signal)
  }

  /** The session that was started for an attempt before a crash, and is not in its book. */
  private lost(mission: Mission, attempt: Attempt, reviews: boolean): string | null {
    const known = (run: RunInfo): boolean => attempt.runs.includes(run.id)
    return this.sessionsOf(mission.id).find((run) => run.mission!.attempt === attempt.id && run.mission!.reviews === reviews && !known(run))?.id ?? null
  }

  private hasHeard(run: string, message: string): boolean {
    const chat = this.agents.chat(run)
    if (!chat) return false
    const last = chat.entries.findLast(({ item }) => item.type === 'user_message')?.item
    return chat.queued.includes(message) || (last?.type === 'user_message' && last.text === message)
  }

  sessionsOf(id: string): RunInfo[] {
    return this.agents.runs().filter((run) => run.mission?.id === id)
  }

  // ---- what the agents do --------------------------------------------------------------

  private partOf(run: string): MissionPart | null {
    return this.agents.run(run)?.mission ?? null
  }

  private heard(run: string, report: Report): void {
    const part = this.partOf(run)
    if (!part || !missions.get(this.store, part.id)) return
    if (part.attempt === null) return this.planned(part.id, report.ok ? null : report.text)
    this.change(part.id, (mission) => {
      const found = progress.ofRun(mission, run)
      if (!found) return
      if (found.reviews) progress.reviewed(mission, found.step, found.attempt, report.ok, report.text)
      else progress.reported(found.step, found.attempt, report.ok, report.text)
    })
  }

  /** Its planner is through. Without a plan the user has to know. */
  private planned(id: string, why: string | null): void {
    this.change(id, (mission) => {
      if (mission.state === 'plan' && mission.steps.length === 0) mission.trouble = why?.trim() || t('mission.no_plan')
    })
  }

  private async ended(run: string, state: 'done' | 'failed' | 'stopped', reported = false): Promise<void> {
    const part = this.partOf(run)
    if (!part || !missions.get(this.store, part.id)) return
    this.idle.delete(run)
    await this.count(part.id, part.attempt)
    if (this.closed || !missions.get(this.store, part.id)) return
    // What it said was heard already.
    if (reported) return this.go(part.id)
    if (part.attempt === null) return this.planned(part.id, this.lastError(run) ?? null)
    this.change(part.id, (mission) => {
      const found = progress.ofRun(mission, run)
      // One that is to be told something is started again for it.
      if (!found || found.attempt.message !== null) return
      const isWaitedFor = found.attempt.phase === (found.reviews ? 'reviewing' : 'working')
      progress.exited(found.step, found.attempt, found.reviews, state === 'stopped' ? 'The user stopped the agent.' : this.lastError(run))
      // Whoever stops an agent does not want the next one to begin at once.
      if (state === 'stopped' && isWaitedFor && mission.state === 'running') progress.pause(mission, tf('mission.agent_stopped', { step: found.step.title }))
    })
  }

  private lastError(run: string): string | undefined {
    const last = this.agents.chat(run)?.entries.findLast(({ item }) => item.type === 'error')?.item
    return last?.type === 'error' ? last.text : undefined
  }

  /** A session of a mission changed: where it works, and whether its turn is over. */
  private moved(run: string): void {
    const info = this.agents.run(run)
    const part = info?.mission
    if (!info || !part) return
    const wasBusy = !this.idle.has(run)
    if (info.state !== 'idle') this.idle.delete(run)
    else if (wasBusy) {
      this.idle.set(run, Date.now())
      void this.count(part.id, part.attempt)
    }
    // The plan is there, and whoever wrote it is free now.
    if (part.attempt === null && wasBusy && info.state === 'idle') return this.go(part.id)
    if (!part.attempt || part.reviews || info.state === 'queued' || !info.cwd) return
    const mission = missions.get(this.store, part.id)
    const known = mission && progress.ofRun(mission, run)?.attempt
    if (known && (known.cwd !== info.cwd || known.branch !== info.branch)) this.change(part.id, (now) => {
      const found = progress.ofRun(now, run)
      if (found) progress.placed(found.attempt, info.cwd, info.branch)
    })
  }

  /** Once a second: agents that are done with their turn and said nothing are asked for their report. */
  tick(): void {
    const now = Date.now()
    for (const [run, since] of this.idle) {
      if (now - since < this.silentMs) continue
      const info = this.agents.run(run)
      this.idle.set(run, now)
      // On a usage limit it goes on by itself, and what it left running (tests, a build) may still wake it.
      if (info?.state !== 'idle' || info.limit_reset !== null || info.background.length > 0 || (this.agents.chat(run)?.queued.length ?? 0) > 0) continue
      const mission = info.mission && missions.get(this.store, info.mission.id)
      const found = mission && mission.state === 'running' && progress.ofRun(mission, run)
      if (!found || found.attempt.message !== null || found.attempt.phase !== (found.reviews ? 'reviewing' : 'working') || (found.reviews && found.attempt.review_run !== run)) continue
      const what = this.edit(mission.id, (fresh) => {
        const again = progress.ofRun(fresh, run)!
        return progress.silent(again.step, again.attempt, again.reviews)
      })
      if (what === 'remind') this.agents.sendFromChat(run, reminder(found.reviews), false)
      this.go(mission.id)
    }
  }

  /** What its sessions have used so far. */
  private async count(id: string, attemptId: string | null): Promise<void> {
    const mission = missions.get(this.store, id)
    if (!mission) return
    const goesOn = attemptsOf(mission).some(({ runs }) => runs.includes(mission.planner ?? ''))
    const runs = attemptId === null ? (mission.planner && !goesOn ? [mission.planner] : []) : (attemptsOf(mission).find((attempt) => attempt.id === attemptId)?.runs ?? [])
    const used = (await Promise.all(runs.map((run) => this.agents.tokens(run).catch(() => null)))).filter((one) => one !== null)
    if (used.length === 0 || this.closed || !missions.get(this.store, id)) return
    const sum = used.reduce((a, b) => ({ input: a.input + b.input, output: a.output + b.output, cache_read: a.cache_read + b.cache_read, cache_write: a.cache_write + b.cache_write }))
    const put = (now: Mission): Tokens | undefined => (attemptId === null ? now.plan_tokens : attemptsOf(now).find((attempt) => attempt.id === attemptId)?.tokens)
    if (JSON.stringify(put(mission)) !== JSON.stringify(sum)) this.edit(id, (now) => void Object.assign(put(now) ?? {}, sum))
  }

  /** What was said and what ended while nobody listened. */
  private catchUp(mission: Mission): void {
    for (const attempt of attemptsOf(mission)) this.catchUpOn(mission.id, attempt)
    this.go(mission.id)
  }

  private catchUpOn(id: string, attempt: Attempt): void {
    const reviews = attempt.phase === 'reviewing'
    const run = attempt.phase === 'working' ? attempt.run : reviews ? attempt.review_run : null
    if (!run || attempt.message !== null) return
    const info = this.agents.run(run)
    const report = info && this.agents.reportOf(run)
    // What it said before it was sent back is no news.
    if (report && (reviews || report.text !== attempt.report)) this.heard(run, report)
    else if (!info || info.state === 'stopped') {
      const resumes = info?.resumable === true
      this.edit(id, (now) => {
        const found = progress.ofRun(now, run)
        if (found) progress.interrupted(found.attempt, reviews, resumes, PICKED_UP)
      })
    } else if (info.state === 'done' || info.state === 'failed') void this.ended(run, info.state)
    else this.moved(run)
  }
}

const attemptsOf = (mission: Mission): Attempt[] => mission.steps.flatMap((step) => step.attempts)

/** A question by what it is about: one that comes again after more work is a new one. */
const keyOf = ({ kind, step }: progress.Question): string => `${kind} ${step ? `${step.id} ${step.attempts.map(({ fixes, runs }) => `${fixes}.${runs.length}`).join()}` : ''}`

function need(mission: Mission, attempt: string): { step: Step; attempt: Attempt } {
  for (const step of mission.steps) {
    const found = step.attempts.find(({ id }) => id === attempt)
    if (found) return { step, attempt: found }
  }
  throw new Error(`no attempt \`${attempt}\` in ${mission.id}`)
}
function needStep(mission: Mission, id: string): Step {
  const step = mission.steps.find((step) => step.id === id)
  if (!step) throw new Error(`no step \`${id}\` in ${mission.id}`)
  return step
}
