import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxItem } from '../../src/core/inbox'
import { RunInfo } from '../../src/core/orchestrator'
import { NoticeHistory } from '../../src/main/notice_history'
import { Notices } from '../../src/main/notices'
import type { MissionView } from '../../src/shared/missions'
import type { MissionQuestion, Notice, NoticeUpdate } from '../../src/shared/notices'
import { DEFAULT_PREFS } from '../../src/shared/prefs'

const ROOT = '/w/shop'

/** The app around the notices, as a test needs it. */
function setup() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-notices-')), 'notifications.json')
  const state = {
    prefs: structuredClone({ notify: true, sound: true, notices: DEFAULT_PREFS.notices }), runs: new Map<string, RunInfo>(), items: [] as InboxItem[], muted: '', front: true, screen: null as string | null,
    system: [] as { notice: Notice; gone: boolean }[], missions: new Map<string, MissionView>()
  }
  const history = new NoticeHistory((notice) => `${notice.agent} ${notice.kind}`, file)
  const notices = new Notices(history, {
    prefs: () => state.prefs, run: (_root, id) => state.runs.get(id) ?? null, saying: (_root, id) => ({ text: `says ${id}`, ask: null }), asks: () => state.items.filter((item) => item.state === 'open'),
    mission: (_root, id) => state.missions.get(id) ?? null, missionSays: (_mission, question) => (question ? `${question.kind} ${question.step}` : 'over'), isMuted: (_root, cwd) => cwd === state.muted, inFront: () => state.front, isOnScreen: (_root, id) => id === state.screen,
    tellSystem: (notice) => {
      const shown = { notice, gone: false }
      state.system.push(shown)
      return () => (shown.gone = true)
    }
  })
  const updates: string[] = []
  notices.on('update', (update: NoticeUpdate) => updates.push(update.kind === 'show' ? `show ${update.notice.run_id ?? update.notice.mission_id ?? update.notice.title}` : update.kind === 'ring' ? `ring ${update.sound}` : 'drop'))
  /** A session comes into a state, as the orchestrator tells it. */
  const run = (id: string, over: Partial<RunInfo>): void => {
    const before = state.runs.get(id)
    state.runs.set(id, { ...RunInfo.bare(id, 'working', false), title: `Task ${id}`, agent: 'codex', cwd: ROOT, ...before, ...over })
    notices.moved(ROOT, id)
    if (over.state === 'waiting' && before?.state !== 'waiting') notices.happened('needs_you', ROOT, id)
    if (over.unseen) notices.happened('finished', ROOT, id)
    if (over.state === 'failed') notices.happened('failed', ROOT, id)
  }
  const ask = (id: string | null, title = 'Which port?'): InboxItem => {
    const item = { ...InboxItem.new_('question', 'Lead · Codex', title, title), run_id: id }
    state.items.push(item)
    notices.asked(ROOT)
    return item
  }
  const answer = (item: InboxItem): void => {
    item.state = 'answered'
    notices.asked(ROOT)
  }
  /** A mission asks these things now, by the title of the step, as its driver tells it. */
  const mission = (id: string, asks: MissionQuestion[], over: Partial<MissionView> = {}): void => {
    const before = state.missions.get(id)
    const steps = [{ id: 's1', title: 'Cart' }, { id: 's2', title: 'Mail' }]
    const now = {
      root: ROOT, id, title: `Mission ${id}`, state: 'running', delivered: false, trouble: null, seat: { agent: 'codex' }, steps, ...over,
      questions: asks.map(({ kind, step }) => ({ kind, step: steps.find(({ title }) => title === step)?.id ?? null }))
    } as unknown as MissionView
    state.missions.set(id, now)
    notices.missionMoved(ROOT, id)
    for (const question of asks) if (!before?.questions.some(({ kind, step }) => kind === question.kind && steps.find(({ id }) => id === step)?.title === (question.step ?? undefined))) notices.missionHappened(ROOT, id, question)
    if (now.state === 'done' && before?.state !== 'done') notices.missionHappened(ROOT, id, null)
  }
  return { state, history, notices, updates, run, ask, answer, mission, file }
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
afterEach(() => void vi.useRealTimers())

describe('notices', () => {
  it('waits a moment, then tells who needs the user, once and with one sound', () => {
    const { run, ask, updates, notices } = setup()
    run('a', { state: 'waiting' })
    ask('a')
    run('b', { state: 'idle', unseen: true })
    vi.advanceTimersByTime(900)
    expect(updates).toEqual([])
    vi.advanceTimersByTime(300)
    expect(updates).toEqual(['show a', 'show b', 'ring request'])
    expect(notices.all()).toMatchObject([{ kind: 'finished', title: 'Task b', text: 'says b' }, { kind: 'needs_you', title: 'Task a', agent: 'codex', unread: true }])
  })

  it('says nothing of what is answered in that moment, or looked at', () => {
    const { run, state, updates, notices } = setup()
    run('a', { state: 'waiting' })
    run('b', { state: 'waiting' })
    vi.advanceTimersByTime(500)
    run('a', { state: 'working' })
    state.screen = 'b'
    vi.advanceTimersByTime(5000)
    expect(updates).toEqual([])
    expect(notices.all()).toEqual([])
  })

  it('takes a card back when the session goes on, and counts it as read', () => {
    const { run, updates, notices } = setup()
    run('a', { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    expect(notices.unread()).toBe(1)
    run('a', { state: 'working' })
    expect(updates).toEqual(['show a', 'ring request', 'drop'])
    expect(notices.unread()).toBe(0)
  })

  it('tells the next question of a session that still waits, and not the same one again', () => {
    const { run, ask, answer, updates } = setup()
    run('a', { state: 'waiting' })
    const first = ask('a')
    vi.advanceTimersByTime(1200)
    ask('a', 'And which host?')
    answer(first)
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['show a', 'ring request', 'drop', 'show a', 'ring request'])
  })

  it('tells of a question from outside its sessions, until it is answered', () => {
    const { ask, answer, updates, notices } = setup()
    const item = ask(null)
    vi.advanceTimersByTime(1200)
    expect(notices.all()).toMatchObject([{ kind: 'needs_you', title: 'Lead · Codex', text: 'Which port?', run_id: null, root: ROOT }])
    answer(item)
    expect(updates).toEqual(['show Lead · Codex', 'ring request', 'drop'])
  })

  it('has no news of what was asked before the workspace opened', () => {
    const { state, notices, updates } = setup()
    state.runs.set('a', { ...RunInfo.bare('a', 'waiting', false), cwd: ROOT })
    state.items.push({ ...InboxItem.new_('question', 'Codex', '?', '?'), run_id: 'a' })
    notices.opened(ROOT)
    notices.asked(ROOT)
    vi.advanceTimersByTime(5000)
    expect(updates).toEqual([])
  })

  it('goes to the system when Cosmo is not in front, and is taken back there', () => {
    const { run, state, updates } = setup()
    state.front = false
    state.screen = 'a'
    run('a', { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['ring request'])
    expect(state.system).toMatchObject([{ notice: { run_id: 'a' }, gone: false }])
    run('a', { state: 'working' })
    expect(state.system[0]!.gone).toBe(true)
  })

  it('shows three at most', () => {
    const { run, updates } = setup()
    for (const id of ['a', 'b', 'c', 'd']) run(id, { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['show a', 'show b', 'show c', 'show d', 'drop', 'ring request'])
  })

  it('keeps to what the user chose', () => {
    const { run, state, updates, notices } = setup()
    state.prefs.notices.finished = false
    state.prefs.notices.agent_sounds = { codex: 'off' }
    state.muted = '/w/quiet'
    run('a', { state: 'idle', unseen: true })
    run('b', { state: 'waiting', cwd: '/w/quiet' })
    run('c', { state: 'failed' })
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['show c'])
    state.prefs.notify = false
    run('d', { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    // The history has it all the same.
    expect(updates).toEqual(['show c'])
    expect(notices.all().map((notice) => notice.run_id)).toEqual(['d', 'c'])
  })

  it('leads to the newest one that was not looked at', () => {
    const { run, notices } = setup()
    run('a', { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    run('b', { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    notices.say({ title: 'Built' })
    expect([notices.target()?.run_id, notices.target()?.run_id, notices.target()]).toEqual(['b', 'a', null])
  })

  it('forgets a workspace that closes', () => {
    const { run, notices, updates } = setup()
    run('a', { state: 'waiting' })
    vi.advanceTimersByTime(1200)
    run('b', { state: 'waiting' })
    notices.closed(ROOT)
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['show a', 'ring request', 'drop'])
  })
})

describe('notices of missions', () => {
  const CART: MissionQuestion = { kind: 'stuck', step: 'Cart' }
  const MAIL: MissionQuestion = { kind: 'choose', step: 'Mail' }

  it('tells what a mission waits for, and each until it is settled', () => {
    const { mission, updates, notices } = setup()
    mission('m-1', [CART])
    vi.advanceTimersByTime(900)
    expect(updates).toEqual([])
    vi.advanceTimersByTime(300)
    expect(notices.all()).toMatchObject([{ kind: 'needs_you', title: 'Mission m-1', text: 'stuck Cart', agent: null, root: ROOT, run_id: null, mission_id: 'm-1', question: CART, unread: true }])
    mission('m-1', [CART, MAIL])
    vi.advanceTimersByTime(1200)
    expect(notices.unread()).toBe(2)
    mission('m-1', [MAIL])
    expect(notices.all().map(({ text, unread }) => [text, unread])).toEqual([['choose Mail', true], ['stuck Cart', false]])
    expect(updates).toEqual(['show m-1', 'ring request', 'show m-1', 'ring request', 'drop'])
  })

  it('says nothing of what is settled in that moment, or while its page is on screen', () => {
    const { mission, notices, updates } = setup()
    mission('m-1', [CART])
    mission('m-2', [MAIL])
    vi.advanceTimersByTime(500)
    mission('m-1', [])
    notices.showsMission({ root: ROOT, id: 'm-2' })
    vi.advanceTimersByTime(5000)
    expect(updates).toEqual([])
    expect(notices.all()).toEqual([])
  })

  it('counts them as read when the user opens the mission, in front of the screen', () => {
    const { mission, notices, state } = setup()
    state.front = false
    mission('m-1', [CART])
    vi.advanceTimersByTime(1200)
    expect(state.system).toMatchObject([{ notice: { mission_id: 'm-1' }, gone: false }])
    notices.showsMission({ root: ROOT, id: 'm-1' })
    expect(notices.unread()).toBe(1)
    state.front = true
    notices.look()
    expect([notices.unread(), state.system[0]!.gone]).toEqual([0, true])
  })

  it('tells that one is over, until what it made is taken over', () => {
    const { mission, notices, updates } = setup()
    mission('m-1', [])
    mission('m-1', [], { state: 'done' })
    vi.advanceTimersByTime(1200)
    expect(notices.all()).toMatchObject([{ kind: 'finished', text: 'over', mission_id: 'm-1', question: null, unread: true }])
    mission('m-1', [], { state: 'done', delivered: true })
    expect(notices.unread()).toBe(0)
    expect(updates).toEqual(['show m-1', 'ring done', 'drop'])
  })

  it('leaves the end of its sessions to the mission, not what they ask', () => {
    const { run, updates } = setup()
    const part = { mission: { id: 'm-1', attempt: 'a1', reviews: false } }
    run('a', { ...part, state: 'idle', unseen: true })
    run('b', { ...part, state: 'failed' })
    run('c', { ...part, state: 'waiting' })
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['show c', 'ring request'])
  })

  it('keeps to what the user chose', () => {
    const { mission, state, updates, notices } = setup()
    state.prefs.notices.finished = false
    mission('m-1', [], { state: 'done' })
    state.prefs.notices.agent_sounds = { codex: 'off' }
    mission('m-2', [CART])
    vi.advanceTimersByTime(1200)
    expect(updates).toEqual(['show m-2'])
    state.muted = ROOT
    mission('m-3', [CART])
    vi.advanceTimersByTime(1200)
    expect(notices.all()).toHaveLength(1)
  })

  it('knows after a restart what a mission no longer asks', () => {
    const { mission, state, file, notices } = setup()
    mission('m-1', [CART, MAIL])
    vi.advanceTimersByTime(1200)
    expect(notices.unread()).toBe(2)
    notices.close()
    state.missions.set('m-1', { ...state.missions.get('m-1')!, questions: [{ kind: 'choose', step: 's2' }] })
    const again = new Notices(new NoticeHistory(() => '', file), { mission: (_root: string, id: string) => state.missions.get(id) ?? null, asks: () => [], run: () => null } as unknown as ConstructorParameters<typeof Notices>[1])
    again.opened(ROOT)
    expect(again.all().map(({ text, unread }) => [text, unread])).toEqual([['choose Mail', true], ['stuck Cart', false]])
  })
})

describe('the history', () => {
  it('keeps the newest 200 and what was read, on disk', () => {
    const { notices, file } = setup()
    for (let i = 0; i < 210; i++) notices.say({ title: `${i}` })
    notices.mark(notices.all()[0]!.id, false)
    const again = new NoticeHistory(() => '', file)
    expect(again.all()).toHaveLength(200)
    expect(again.unread()).toBe(199)
    expect(again.all()[0]).toMatchObject({ title: '209', unread: false })
  })

  it('reads what an earlier version wrote', () => {
    const { file } = setup()
    fs.writeFileSync(file, JSON.stringify([{ id: 'n1', at: 5, kind: 'needs_you', title: 'Claude needs you', sub: 'Fix the cart', root: ROOT, run_id: 'r1', unread: true }, { id: 'n2', at: 4, kind: 'info', title: 'Built', sub: '', unread: false }]))
    expect(new NoticeHistory(() => '', file).all()).toEqual([
      { id: 'n1', at: 5, kind: 'needs_you', title: 'Fix the cart', text: 'Claude needs you', agent: null, root: ROOT, run_id: 'r1', mission_id: null, question: null, unread: true },
      { id: 'n2', at: 4, kind: 'info', title: 'Built', text: '', agent: null, root: null, run_id: null, mission_id: null, question: null, unread: false }
    ])
  })
})
