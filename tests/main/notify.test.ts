import { folder, root as sandbox } from '../core/util/sandbox'
import path from 'node:path'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import { InboxItem } from '../../src/core/inbox'
import * as inbox from '../../src/core/inbox'
import type { MainWindow } from '../../src/main/main_window'
import { Messages } from '../../src/main/messages'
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
  const workspaces: Workspaces = new Workspaces(prefs, settings, new Messages(), [sessions])
  const sent: unknown[] = []
  const window = { show: () => {}, send: (id: string, payload: unknown) => sent.push([id, payload]), run: () => {} } as unknown as MainWindow
  const notices = createNotices(prefs, sessions, () => workspaces, window)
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
  const ask = (item: InboxItem): void => {
    inbox.push(store, item)
    events.bump('inbox')
  }
  const answer = (id: string, reply: string): void => {
    inbox.update(store, id, (one) => void Object.assign(one, { state: 'answered', reply }))
    events.bump('inbox')
  }
  return { root, sessions, notices, sent, ask, answer }
}

const seconds = { timeout: 5000 }

beforeAll(() => void (system.shown.length = 0))

describe('who waits', () => {
  const work = (id: string, over: Partial<Work> = {}): Work =>
    ({ root: '/w', id, title: id, agent: 'codex', role: null, status: 'working', group: 'working', now: '', asks: [], branch: null, cwd: '', since: 0, live: true, helpers: [], ...over })
  const asking = work('maker', { title: 'Cart', status: 'waiting', now: 'Which port?' })

  it('is everybody that asks, whoever handed them their work', () => {
    expect(whoWaits([work('a', { helpers: [asking] }), work('b'), work('c', { status: 'waiting' })]).map(({ id }) => id)).toEqual(['maker', 'c'])
  })

  it('is in the menu of the tray, by name, and each row leads to it', () => {
    const opened: (Work | null)[] = []
    const menu = trayMenu([work('Checkout', { helpers: [asking] }), work('Emails', { status: 'waiting', now: 'Send them?' })], { open: (one) => opened.push(one), run: () => {}, quit: () => {} })
    expect(menu.slice(0, 4).map(({ label }) => label)).toEqual(['2 agents wait for you', 'Cart', 'Emails', 'One agent is working'])
    ;(menu[1]!.click as () => void)()
    expect(opened).toMatchObject([{ id: 'maker' }])
    if (process.platform === 'darwin') expect(menu[1]!.sublabel).toBe('Which port?')
  })

  it('says it when nobody does', () => {
    expect(trayMenu([], { open: () => {}, run: () => {}, quit: () => {} })[0]).toMatchObject({ label: 'Nobody waits for you', enabled: false })
  })
})

describe('the notices of the app', () => {
  it('tell of a question from outside, lead to its workspace, and are taken back once it is answered', async () => {
    const { root, sessions, notices, sent, ask, answer } = await setup()
    sessions.setFocused(false)
    const item = { ...InboxItem.new_('question', 'Release script', 'Ship it?', 'Ship it?'), run_id: null }
    ask(item)
    await vi.waitFor(() => expect(notices.all()).toMatchObject([{ kind: 'needs_you', title: 'Release script', text: 'Ship it?', root, run_id: null, unread: true }]), seconds)
    const [card] = system.shown
    expect(card).toMatchObject({ title: 'Release script', body: 'Ship it?', closed: false })
    card!.click()
    expect(sent).toMatchObject([['notifications.open', { run_id: null, root }]])
    answer(item.id, 'yes')
    await vi.waitFor(() => expect(notices.unread()).toBe(0), seconds)
    expect(card!.closed).toBe(true)
    await vi.waitFor(() => expect(system.badge).toBe(0), seconds)
  })
})
