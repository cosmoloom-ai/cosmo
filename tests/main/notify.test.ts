import { folder, root as sandbox } from '../core/util/sandbox'
import path from 'node:path'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import { InboxItem } from '../../src/core/inbox'
import * as inbox from '../../src/core/inbox'
import * as missions from '../../src/core/missions'
import { Mission, Step } from '../../src/core/missions'
import { RunInfo } from '../../src/core/orchestrator'
import type { MainWindow } from '../../src/main/main_window'
import { Messages } from '../../src/main/messages'
import { Missions } from '../../src/main/missions'
import { createNotices, followWorkspaces, showBadge } from '../../src/main/notify'
import { PrefsFile } from '../../src/main/prefs_file'
import { Sessions } from '../../src/main/sessions'
import { Settings } from '../../src/main/settings'
import { trayMenu } from '../../src/main/tray'
import { Workspaces } from '../../src/main/workspaces'
import type { Work } from '../../src/shared/work'
import { whoWaits } from '../../src/shared/work'

/** What the system was asked to show. */
const system = vi.hoisted(() => ({ badge: 0, shown: [] as { title: string; body: string; click: () => void; closed: boolean }[] }))
vi.mock('electron', () => ({
  app: { setBadgeCount: (n: number) => void (system.badge = n) }, BrowserWindow: { getAllWindows: () => [] }, nativeImage: {}, Menu: {}, Tray: class {}, dialog: {}, shell: {},
  Notification: class {
    static isSupported = (): boolean => true
    private readonly record
    constructor({ title, body }: { title: string; body: string }) {
      this.record = { title, body, click: () => {}, closed: false }
    }
    on(event: string, act: () => void): void {
      if (event === 'click') this.record.click = act
    }
    show(): void {
      system.shown.push(this.record)
    }
    close(): void {
      this.record.closed = true
    }
  }
}))

/** The services as the app puts them together, with a workspace that is open. */
async function setup() {
  const root = folder('shop')
  // Nothing begins, and nothing is told, in a folder the user does not trust.
  workspace_trust.setTrusted(root, true)
  const prefs = new PrefsFile(path.join(sandbox, `prefs-${Math.random()}.json`))
  prefs.set({ notices: { ...prefs.get().notices, delay_ms: 50 } })
  const settings = new Settings()
  const sessions = new Sessions(settings)
  const driven = new Missions(settings, sessions)
  const workspaces: Workspaces = new Workspaces(prefs, settings, new Messages(), [sessions, driven])
  const sent: unknown[] = []
  const window = { show: () => {}, send: (id: string, payload: unknown) => sent.push([id, payload]), run: () => {} } as unknown as MainWindow
  const notices = createNotices(prefs, sessions, driven, () => workspaces, window)
  notices.clear()
  followWorkspaces(notices, workspaces)
  showBadge(sessions, workspaces)
  await workspaces.open(root)
  onTestFinished(async () => {
    notices.close()
    await workspaces.releaseAll('stop')
  })
  const { store, events } = workspaces.get(root).ws
  // The watch of a folder that was opened a moment ago may not see a change yet: these say it themselves.
  const edit = (id: string, change: (mission: Mission) => void): void => {
    missions.edit(store, id, change)
    events.bump('missions')
  }
  const ask = (item: InboxItem): void => {
    inbox.push(store, item)
    events.bump('inbox')
  }
  const answer = (id: string, reply: string): void => {
    inbox.update(store, id, (one) => void Object.assign(one, { state: 'answered', reply }))
    events.bump('inbox')
  }
  return { root, store, sessions, notices, sent, edit, ask, answer }
}

const step = (id: string, title: string): Step => ({ ...Step.from({ id, title, brief: title }) })
const seconds = { timeout: 5000 }

beforeAll(() => void (system.shown.length = 0))

describe('missions in the notices of the app', () => {
  it('tells of a plan to look at, leads to its page, and takes it back once it was approved or thrown away', async () => {
    const { root, store, sessions, notices, sent, edit } = await setup()
    sessions.setFocused(false)
    const { id } = missions.add(store, Mission.new_('Faster checkout', 'Make it fast.', 'main'))
    edit(id, (mission) => void (mission.steps = [step('s1', 'Cart')]))
    await vi.waitFor(() => expect(notices.all()).toHaveLength(1), seconds)
    expect(notices.all()).toMatchObject([{ kind: 'needs_you', title: 'Faster checkout', text: 'Its plan is ready for you to look at', root, run_id: null, mission_id: id, unread: true }])
    await vi.waitFor(() => expect(system.badge).toBe(1))
    const [card] = system.shown
    expect(card).toMatchObject({ title: 'Faster checkout', body: 'Its plan is ready for you to look at', closed: false })
    card!.click()
    expect(sent).toMatchObject([['notifications.open', { mission_id: id, root }]])

    edit(id, (mission) => void (mission.state = 'stopped'))
    await vi.waitFor(() => expect(notices.unread()).toBe(0), seconds)
    expect(card!.closed).toBe(true)
    await vi.waitFor(() => expect(system.badge).toBe(0), seconds)
  })

  it('says why one stopped, in the words of whatever stopped it', async () => {
    const { store, notices, edit } = await setup()
    const { id } = missions.add(store, { ...Mission.new_('Faster checkout', 'Make it fast.', 'main'), state: 'running' })
    edit(id, (mission) => Object.assign(mission, { state: 'paused', trouble: 'The branch is gone\nmore' }))
    await vi.waitFor(() => expect(notices.all()).toMatchObject([{ text: 'The branch is gone' }]), seconds)
  })
})

describe('who waits', () => {
  const work = (id: string, over: Partial<Work> = {}): Work =>
    ({ root: '/w', id, title: id, agent: 'codex', role: '', status: 'working', group: 'working', now: '', asks: [], branch: null, cwd: '', since: 0, live: true, helpers: [], ...over })
  const mission = (id: string, asks: NonNullable<Work['mission']>['asks'], helpers: Work[]): Work =>
    work(id, { status: 'waiting', group: 'turn', helpers, mission: { state: 'running', done: 0, total: 2, planning: false, asks } })
  const asking = work('maker', { status: 'waiting', now: 'Which port?' })

  it('counts everybody once: a mission only for what it asks itself', () => {
    expect(whoWaits([mission('a', null, [asking]), mission('b', { kind: 'plan', step: null }, []), mission('c', { kind: 'stuck', step: 'Cart' }, [asking])]).map(({ id }) => id)).toEqual(['maker', 'b', 'c', 'maker'])
  })

  it('is in the menu of the tray, by name, and each row leads to it', () => {
    const opened: (Work | null)[] = []
    const menu = trayMenu([mission('Checkout', { kind: 'stuck', step: 'Cart' }, [work('maker')]), mission('Emails', null, [asking])], { open: (one) => opened.push(one), run: () => {}, quit: () => {} })
    expect(menu.slice(0, 4).map(({ label }) => label)).toEqual(['2 agents wait for you', 'Checkout', 'maker', 'One agent is working'])
    ;(menu[1]!.click as () => void)()
    expect(opened).toMatchObject([{ id: 'Checkout', mission: { asks: { kind: 'stuck' } } }])
    if (process.platform === 'darwin') expect(menu[1]!.sublabel).toBe('“Cart” cannot go on without you')
  })

  it('says it when nobody does', () => {
    expect(trayMenu([], { open: () => {}, run: () => {}, quit: () => {} })[0]).toMatchObject({ label: 'Nobody waits for you', enabled: false })
  })
})

describe('sessions in the notices of the app', () => {
  it('tells of a question from outside, and leads to the workspace', async () => {
    const { root, notices, ask, answer } = await setup()
    const item = { ...InboxItem.new_('question', 'Release script', 'Ship it?', 'Ship it?'), run_id: null }
    ask(item)
    await vi.waitFor(() => expect(notices.all()).toMatchObject([{ kind: 'needs_you', title: 'Release script', text: 'Ship it?', root, mission_id: null }]), seconds)
    answer(item.id, 'yes')
    await vi.waitFor(() => expect(notices.unread()).toBe(0), seconds)
    expect(RunInfo.bare('x', 'idle', false).mission).toBeNull()
  })
})
