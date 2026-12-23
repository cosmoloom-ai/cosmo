import { app as electron, BrowserWindow, nativeImage, Notification } from 'electron'
import * as inbox from '../core/inbox'
import { APPROVE, DENY } from '../core/session/messages'
import { AgentKind } from '../core/providers'
import { logWarn } from '../core/store'
import { reason } from '../core/util/paths'
import { coalesce } from '../core/util/timing'
import { mutedAt } from '../core/worktree_meta'
import type { Notice } from '../shared/notices'
import { type Ask, flat, whoWaits } from '../shared/work'
import { askLine, missionLine } from './asking'
import type { MainWindow } from './main_window'
import type { Missions } from './missions'
import { NoticeHistory } from './notice_history'
import { Notices } from './notices'
import type { PrefsFile } from './prefs_file'
import type { Sessions } from './sessions'
import { text } from './text'
import type { Workspaces } from './workspaces'

const MAC = process.platform === 'darwin'
/** The badge follows within this. */
const BADGE_MS = 100

/** What a notice says of its session: `Claude Code needs you`. */
function sentence({ kind, agent, text: said }: Notice): string {
  if (!agent || kind === 'info') return said
  return text(`toast.${kind}`, { agent: AgentKind.label(agent as AgentKind) })
}

const firstLine = (words: string): string => words.trimStart().split('\n', 1)[0]!.replace(/^[#>*\s-]+|\*\*|`/g, '')

/** Tells the user about the sessions of all open workspaces, and shows on the app's icon how many wait. */
export function createNotices(prefs: PrefsFile, sessions: Sessions, missions: Missions, workspaces: () => Workspaces, window: MainWindow): Notices {
  const store = (root: string) => workspaces().find(root)?.ws.store ?? null
  const notices: Notices = new Notices(new NoticeHistory(sentence), {
    prefs: () => prefs.get(),
    run: (root, id) => sessions.run(root, id),
    saying(root, id) {
      const work = flat(sessions.work()).find((one) => one.root === root && one.id === id)
      const ask = work?.asks[0] ?? null
      if (work?.status === 'waiting' || work?.status === 'error') return { text: ask ? askLine(ask) : work.now, ask }
      const last = sessions.of(root).chat(id)?.entries.findLast(({ item }) => item.type === 'agent_text')?.item
      return { text: firstLine(sessions.of(root).reportOf(id)?.text ?? (last?.type === 'agent_text' ? last.text : '')), ask: null }
    },
    mission: (root, id) => (missions.all(root).some((one) => one.id === id) ? missions.view({ root, id }) : null),
    missionSays: (mission, question) => (question ? missionLine(question, mission.trouble) : text('notices.mission_done')),
    asks(root) {
      const at = store(root)
      return at ? inbox.load(at).filter(({ state, kind }) => state === 'open' && (kind === 'question' || kind === 'approval')) : []
    },
    isMuted: (root, cwd) => mutedAt(store(root)!, cwd),
    inFront: () => sessions.inFront,
    isOnScreen: (root, id) => sessions.isOnScreen(root, id),
    tellSystem: (notice, ask) => tellSystem(notice, ask, sessions, window)
  })

  sessions.on('notice', ({ root, run_id, kind }) => notices.happened(kind, root, run_id))
  sessions.on('ended', ({ root, id, state }) => {
    if (state === 'failed') notices.happened('failed', root, id)
  })
  sessions.on('inbox', ({ root }) => notices.asked(root))
  sessions.on('run', ({ root, id }) => notices.moved(root, id))
  sessions.on('look', ({ root, id }) => notices.looked(root, id))
  sessions.on('front', () => queueMicrotask(() => notices.look()))
  missions.on('asks', ({ root, id, kind, step }) => notices.missionHappened(root, id, { kind, step }))
  missions.on('over', ({ root, id }) => notices.missionHappened(root, id, null))
  missions.on('change', ({ root, id }) => notices.missionMoved(root, id))
  return notices
}

/** Follows which workspaces are open; to be called once they are watched. */
export function followWorkspaces(notices: Notices, workspaces: Workspaces): void {
  let known = new Set<string>()
  workspaces.on('change', () => {
    const roots = new Set(workspaces.all().map(({ root }) => root))
    for (const root of roots) if (!known.has(root)) notices.opened(root)
    for (const root of known) if (!roots.has(root)) notices.closed(root)
    known = roots
  })
}

/** Notifications that are on screen: the system calls back only those somebody holds. */
const onScreen = new Set<Notification>()

/** A notification of the system. A permission can be answered right there, where the system has buttons for it. */
function tellSystem(notice: Notice, ask: Ask | null, sessions: Sessions, window: MainWindow): () => void {
  if (!Notification.isSupported()) return () => {}
  const isDecision = ask !== null && ask.kind !== 'question'
  const [first, second] = notice.agent ? [notice.title, sentence(notice)] : [notice.title, '']
  const shown = new Notification({
    title: MAC || !second ? first : second, ...(MAC && second && { subtitle: second }), body: MAC || !second ? notice.text : [first, notice.text].filter(Boolean).join('\n'),
    // Cosmo's own sound plays, if any.
    silent: true, ...(isDecision && { actions: [{ type: 'button', text: text('ask.allow') }, { type: 'button', text: text('ask.deny') }] }),
    ...(notice.kind === 'needs_you' && { urgency: 'critical' })
  })
  const { root, run_id } = notice
  shown.on('click', () => {
    window.show()
    if (root) window.send('notifications.open', notice)
  })
  shown.on('action', ({ actionIndex }) => {
    try {
      if (root && ask) sessions.of(root).answer(ask.item, actionIndex === 0 ? APPROVE : DENY)
    } catch (e) {
      logWarn(`answer from a notification: ${reason(e)}`)
      if (root && run_id) window.run('notifications.open', notice)
    }
  })
  const forget = (): void => void onScreen.delete(shown)
  shown.on('close', forget)
  shown.on('failed', forget)
  onScreen.add(shown)
  shown.show()
  return () => {
    forget()
    shown.close()
  }
}

/** The number of agents and missions that wait for the user on the app's icon; on Windows, where there is none, a dot on its button in the taskbar. */
export function showBadge(sessions: Sessions, workspaces: Workspaces): void {
  let shown = 0
  const update = coalesce(() => {
    const waiting = whoWaits(sessions.work()).length
    if (waiting === shown) return
    const isMore = waiting > shown
    shown = waiting
    electron.setBadgeCount(waiting)
    if (process.platform !== 'win32') return
    for (const window of BrowserWindow.getAllWindows()) {
      window.setOverlayIcon(waiting ? dot() : null, waiting ? text('home.turn', { n: waiting }) : '')
      if (isMore && !window.isFocused()) window.flashFrame(true)
    }
  }, 0, BADGE_MS)
  sessions.on('change', update)
  workspaces.on('change', update)
}

/** Cosmo's orange as a dot of 16 points. */
function dot(): Electron.NativeImage {
  const [size, orange] = [32, [0x43, 0x6f, 0xee]]
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = Math.min(1, Math.max(0, size / 2 - Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2)))
      pixels.set([...orange, 0xff].map((part) => Math.round(part * inside)), (y * size + x) * 4)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: 2 })
}
