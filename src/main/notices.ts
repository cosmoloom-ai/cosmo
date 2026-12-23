import type { InboxItem } from '../core/inbox'
import { now } from '../core/model'
import { type RunInfo, RunState } from '../core/orchestrator'
import { Emitter } from '../core/util/emitter'
import type { MissionView } from '../shared/missions'
import { type MissionQuestion, MOST_SHOWN, type Notice, type NoticeKind, type NoticeUpdate } from '../shared/notices'
import type { NoticePrefs } from '../shared/prefs'
import type { SoundKind } from '../shared/settings'
import type { Ask } from '../shared/work'
import type { NoticeHistory } from './notice_history'

interface Events {
  /** The history changed. */
  change: void
  update: NoticeUpdate
}

/** What notices are about, and where they go: the app, or a test's own. */
export interface Surroundings {
  prefs(): { notify: boolean; sound: boolean; notices: NoticePrefs }
  run(root: string, id: string): RunInfo | null
  /** What the lists say about a session now: what it asks, reported, or why it failed. */
  saying(root: string, id: string): { text: string; ask: Ask | null }
  mission(root: string, id: string): MissionView | null
  /** What a mission waits for, in a sentence; for null, that it is over. */
  missionSays(mission: MissionView, question: MissionQuestion | null): string
  /** What agents wait for in a workspace: open questions and approvals. */
  asks(root: string): InboxItem[]
  isMuted(root: string, cwd: string): boolean
  /** The user looks at Cosmo, and at this session. */
  inFront(): boolean
  isOnScreen(root: string, id: string): boolean
  /** Shows it outside of Cosmo's windows. Returns how to take it back. */
  tellSystem(notice: Notice, ask: Ask | null): () => void
}

interface Held {
  kind: Exclude<NoticeKind, 'info'>
  root: string
  /** Null for a mission, and when something outside of Cosmo's sessions asks. */
  run_id: string | null
  item: InboxItem | null
  mission: { id: string; question: MissionQuestion | null } | null
  due: number
}

const isSame = (a: MissionQuestion | null | undefined, b: MissionQuestion | null | undefined): boolean => a?.kind === b?.kind && a?.step === b?.step

/** Notices whose time comes within this are told together, with one sound. */
const BATCH_MS = 150

const keyOf = (root: string, id: string | null): string => `${root}\n${id ?? ''}`

/**
 * Tells the user what happens in sessions they do not look at: a line in the history, a card in the window or, when that is not in
 * front, a notification of the system, and a sound. A notice waits a moment first; what is over by then is not told, and what is
 * dealt with later goes again.
 */
export class Notices extends Emitter<Events> {
  private held: Held[] = []
  private timer: NodeJS.Timeout | null = null
  /** The questions of each waiting session that were told, so that only a new one is told again. */
  private readonly told = new Map<string, Set<string>>()
  /** What is on screen now, the newest last. */
  private shown: { notice: Notice; takeBack: () => void }[] = []
  /** The mission whose page is on screen. */
  private page: { root: string; id: string } | null = null
  /** Whether a turn that ended was looked at is known only of those since then. */
  private readonly started = now()

  constructor(private readonly history: NoticeHistory, private readonly around: Surroundings) {
    super()
  }

  all(): readonly Notice[] {
    return this.history.all()
  }

  unread(): number {
    return this.history.unread()
  }

  // ---- what happens ----

  /** A session began to wait for the user, ended its turn, or failed. How one ends that works on a mission is the mission's business. */
  happened(kind: Held['kind'], root: string, run_id: string): void {
    if (kind !== 'needs_you' && this.around.run(root, run_id)?.mission) return
    this.hold({ kind, root, run_id, item: null, mission: null })
  }

  /** A mission waits for the user with something new; without a question all of it is done. */
  missionHappened(root: string, id: string, question: MissionQuestion | null): void {
    this.hold({ kind: question ? 'needs_you' : 'finished', root, run_id: null, item: null, mission: { id, question } })
  }

  /** A mission changed, or with '' any of the workspace: what was told of it may be settled. */
  missionMoved(root: string, id: string): void {
    this.settle((notice) => {
      if (notice.root !== root || notice.mission_id === null || (id !== '' && notice.mission_id !== id)) return false
      return this.isMissionOver(this.around.mission(root, notice.mission_id), notice.question)
    })
  }

  /** The page of a mission is on screen, or no longer. */
  showsMission(mission: { root: string; id: string } | null): void {
    this.page = mission
    this.look()
  }

  /** Cosmo is in front: the user sees what is on screen. */
  look(): void {
    const { page } = this
    if (page && this.around.inFront()) this.settle((notice) => notice.root === page.root && notice.mission_id === page.id)
  }

  /** What was asked before this workspace opened is no news. Nobody waits any more for an answer an earlier Cosmo told of. */
  opened(root: string): void {
    for (const item of this.around.asks(root)) this.toldOf(root, item.run_id).add(item.id)
    this.settle((notice) => notice.kind === 'needs_you' && notice.root === root && notice.run_id !== null && !this.waits(root, notice.run_id))
    this.missionMoved(root, '')
  }

  /** The Inbox of a workspace changed: somebody may ask something new, and what was asked may be answered. */
  asked(root: string): void {
    const open = this.around.asks(root)
    for (const item of open) {
      if (this.toldOf(root, item.run_id).has(item.id)) continue
      if (item.run_id === null || this.waits(root, item.run_id)) this.hold({ kind: 'needs_you', root, run_id: item.run_id, item: item.run_id === null ? item : null, mission: null })
    }
    const orphans = this.told.get(keyOf(root, null))
    for (const id of orphans ?? []) if (!open.some((item) => item.id === id)) orphans!.delete(id)
    this.settle((notice) => notice.root === root && notice.run_id === null && notice.mission_id === null && notice.kind === 'needs_you' && !open.some((item) => item.run_id === null))
  }

  /** A session changed: what was told about it may be dealt with. */
  moved(root: string, id: string): void {
    const waits = this.waits(root, id)
    if (!waits) this.told.delete(keyOf(root, id))
    const run = this.around.run(root, id)
    this.settle((notice) => notice.root === root && notice.run_id === id && isOver(notice.kind, run) && (notice.kind !== 'finished' || notice.at >= this.started))
  }

  /** The user opened a session. */
  looked(root: string, id: string): void {
    this.settle((notice) => notice.root === root && notice.run_id === id)
  }

  closed(root: string): void {
    if (this.page?.root === root) this.page = null
    this.held = this.held.filter((held) => held.root !== root)
    for (const key of this.told.keys()) if (key.startsWith(`${root}\n`)) this.told.delete(key)
    for (const { notice } of this.shown.filter(({ notice }) => notice.root === root)) this.drop(notice.id)
  }

  // ---- telling ----

  /** Tells something at once: from the `cosmo` command, a plugin, or Cosmo itself. It may lead to a session. */
  say(notice: { title: string; text?: string; kind?: 'info' | 'failed'; root?: string | null; run_id?: string | null; agent?: string | null }, sound: SoundKind | null = null): void {
    const { title, text = '', kind = 'info', root = null, run_id = null, agent = null } = notice
    this.tell(this.history.push({ kind, title, text, agent, root, run_id, mission_id: null, question: null }), null)
    if (sound && this.around.prefs().sound) this.emit('update', { kind: 'ring', sound })
    this.emit('change')
  }

  private hold(held: Omit<Held, 'due'>): void {
    if (this.held.some((other) => other.kind === held.kind && other.root === held.root && other.run_id === held.run_id && other.item?.id === held.item?.id && other.mission?.id === held.mission?.id && isSame(other.mission?.question, held.mission?.question))) return
    this.held.push({ ...held, due: performance.now() + this.around.prefs().notices.delay_ms })
    this.arm()
  }

  private arm(): void {
    if (this.timer || this.held.length === 0) return
    const next = Math.min(...this.held.map(({ due }) => due))
    this.timer = setTimeout(() => this.release(), Math.max(0, next - performance.now()))
  }

  private release(): void {
    this.timer = null
    const until = performance.now() + BATCH_MS
    const due = this.held.filter((held) => held.due <= until)
    this.held = this.held.filter((held) => held.due > until)
    const sounds = due.map((held) => this.deliver(held))
    // Whoever waits for the user is heard, whatever else ended at the same time.
    const sound = sounds.includes('request') ? 'request' : sounds.find((one) => one !== null)
    if (sound) this.emit('update', { kind: 'ring', sound })
    if (due.length > 0) this.emit('change')
    this.arm()
  }

  /** Tells what is still so; the sound it makes. */
  private deliver({ kind, root, run_id, item, mission }: Held): SoundKind | null {
    if (mission) return this.deliverMission(root, mission)
    const { sound, notices } = this.around.prefs()
    const run = run_id === null ? null : this.around.run(root, run_id)
    if (run_id !== null && (!run || isOver(kind, run))) return null
    if (kind === 'needs_you' && !this.isNews(root, run_id, item)) return null
    if (run && this.around.inFront() && this.around.isOnScreen(root, run.id)) return null
    if (!notices[kind === 'failed' ? 'errors' : kind] || (run && this.around.isMuted(root, run.cwd))) return null
    const { text, ask } = run ? this.around.saying(root, run.id) : { text: item!.title || item!.body, ask: null }
    this.settle((notice) => run !== null && notice.root === root && notice.run_id === run.id)
    this.tell(this.history.push({ kind, title: run?.title ?? item!.from, text, agent: run?.agent ?? null, root, run_id, mission_id: null, question: null }), ask)
    if (!sound || (run && notices.agent_sounds[run.agent] === 'off')) return null
    return kind === 'needs_you' ? 'request' : 'done'
  }

  private deliverMission(root: string, { id, question }: NonNullable<Held['mission']>): SoundKind | null {
    const { sound, notices } = this.around.prefs()
    const mission = this.around.mission(root, id)
    if (!mission || this.isMissionOver(mission, question)) return null
    if (this.around.inFront() && this.page?.root === root && this.page.id === id) return null
    if (!notices[question ? 'needs_you' : 'finished'] || this.around.isMuted(root, root)) return null
    // Other questions of it stay: each is about something else.
    this.tell(this.history.push({ kind: question ? 'needs_you' : 'finished', title: mission.title, text: this.around.missionSays(mission, question), agent: null, root, run_id: null, mission_id: id, question }), null)
    if (!sound || notices.agent_sounds[mission.seat.agent] === 'off') return null
    return question ? 'request' : 'done'
  }

  /** Whether a mission waits no more for this; without a question, whether what it made was taken over. */
  private isMissionOver(mission: MissionView | null, question: MissionQuestion | null): boolean {
    if (!mission) return true
    if (!question) return mission.state !== 'done' || mission.delivered
    return !mission.questions.some(({ kind, step }) => isSame(question, { kind, step: mission.steps.find(({ id }) => id === step)?.title ?? null }))
  }

  /** Whether a waiting session asks something that was not told. One that only shows a prompt on its screen has nothing to tell apart. */
  private isNews(root: string, run_id: string | null, item: InboxItem | null): boolean {
    const open = item ? [item] : this.around.asks(root).filter((one) => one.run_id === run_id)
    if (item && !this.around.asks(root).some(({ id }) => id === item.id)) return false
    const told = this.toldOf(root, run_id)
    const news = open.length === 0 || open.some(({ id }) => !told.has(id))
    for (const { id } of open) told.add(id)
    return news
  }

  private tell(notice: Notice, ask: Ask | null): void {
    if (!this.around.prefs().notify) return
    const isInFront = this.around.inFront()
    const takeBack = isInFront ? () => this.emit('update', { kind: 'drop', id: notice.id }) : this.around.tellSystem(notice, ask)
    if (isInFront) this.emit('update', { kind: 'show', notice })
    this.shown.push({ notice, takeBack })
    for (const { notice: oldest } of this.shown.slice(0, -MOST_SHOWN)) this.drop(oldest.id)
  }

  /** Takes a card or notification off the screen. */
  private drop(id: string): void {
    const at = this.shown.findIndex(({ notice }) => notice.id === id)
    if (at >= 0) this.shown.splice(at, 1)[0]!.takeBack()
  }

  /** These are dealt with: they are read, and nothing on screen speaks of them any more. */
  private settle(which: (notice: Notice) => boolean): void {
    for (const { notice } of this.shown.filter(({ notice }) => which(notice))) this.drop(notice.id)
    if (this.history.mark(which, false)) this.emit('change')
  }

  private waits(root: string, id: string): boolean {
    const run = this.around.run(root, id)
    return run !== null && RunState.needsYou(run.state)
  }

  private toldOf(root: string, id: string | null): Set<string> {
    const key = keyOf(root, id)
    let told = this.told.get(key)
    if (!told) this.told.set(key, (told = new Set()))
    return told
  }

  // ---- the user ----

  mark(id: string, unread: boolean): void {
    if (!unread) this.drop(id)
    if (this.history.mark((notice) => notice.id === id, unread)) this.emit('change')
  }

  markAllRead(): void {
    this.settle(() => true)
  }

  clear(): void {
    this.settle(() => true)
    this.history.clear()
    this.emit('change')
  }

  /** The newest one that leads somewhere and was not looked at; it counts as looked at from now on. */
  target(): Notice | null {
    const found = this.history.all().find((notice) => notice.unread && notice.root !== null) ?? null
    if (found) this.mark(found.id, false)
    return found
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    this.held = []
    for (const { notice } of [...this.shown]) this.drop(notice.id)
  }
}

/** Whether what a notice said is no longer so. */
function isOver(kind: NoticeKind, run: RunInfo | null): boolean {
  if (kind === 'info') return false
  if (!run) return true
  if (kind === 'needs_you') return !RunState.needsYou(run.state)
  return kind === 'finished' ? !run.unseen : run.state !== 'failed'
}
