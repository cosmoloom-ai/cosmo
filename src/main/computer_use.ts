import { type BrowserWindow, globalShortcut, screen } from 'electron'
import * as computer from '../core/computer'
import { MethodError } from '../core/control_messages'
import { logWarn } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { reason } from '../core/util/paths'
import type { ComputerState, ComputerUsers } from '../shared/computer'
import type { App } from './app'
import { accelerator } from './menus'
import { computerAccess } from './system_access'
import { text } from './text'
import { openWindow } from './windows'

/** An agent thinks between two actions: the sign stays, and the key works, this long after the last one. */
const LINGER_MS = 45_000
const [SIGN_WIDTH, SIGN_HEIGHT, SIGN_TOP] = [440, 48, 10]

/** One session at work with other apps. */
interface User {
  running: number
  timer: NodeJS.Timeout | null
}

/**
 * Computer use: who may, who does, and the stop. A session may only while its permission is in the file, which is read for every single
 * command. While one uses the computer a sign stands over all windows, and a key that works everywhere takes the permission back and
 * breaks off what runs.
 */
export class ComputerUse extends Emitter<{ change: void }> {
  private readonly users = new Map<string, User>()
  private readonly refused = new Set<string>()
  private halt = Promise.withResolvers<never>()
  private sign: BrowserWindow | null = null
  private key: string | null = null

  constructor(private readonly app: App) {
    super()
    this.halt.promise.catch(() => {})
  }

  state(id: string): ComputerState {
    return { supported: computer.supported(), allowed: computer.sessionAllowed(id), using: this.users.has(id), access: computerAccess() }
  }

  now(): ComputerUsers {
    return { users: [...this.users.keys()].map((id) => this.describe(id)), key: this.key }
  }

  allow(id: string, on: boolean): void {
    computer.setSessionAllowed(id, on)
    this.refused.delete(id)
    if (!on && this.users.has(id)) this.end([id])
    this.emit('change')
  }

  /** `cosmo computer …` of a session. */
  async call(command: string, id: string, params: unknown): Promise<object> {
    if (command === 'capabilities') return computer.execute(command, params)
    const allowed = computer.sessionAllowed(id)
    if (command === 'permissions') return { ...(await computer.execute(command, params)), session: { id: id || null, allowed } }
    if (!allowed) {
      this.tellOfRefusal(id)
      throw new MethodError('computer_use_not_allowed', id ? 'the user has not allowed this session to use other apps (they can in the "…" menu of its task)' : 'only a session in Cosmo can use other apps')
    }
    if (!computer.supported()) return computer.execute(command, params)
    const done = this.begin(id)
    try {
      return await Promise.race([computer.execute(command, params), this.halt.promise])
    } finally {
      done()
    }
  }

  /** Everybody who uses the computer now stops, in the middle of what they do, and may no longer. */
  stop(): void {
    if (this.users.size) this.end([...this.users.keys()])
  }

  private end(ids: readonly string[]): void {
    const titles = ids.map((id) => this.describe(id).title)
    // First the permission: what is asked for from now on is refused.
    for (const id of ids) {
      computer.setSessionAllowed(id, false)
      this.forget(id)
    }
    computer.stopNow()
    this.halt.reject(new MethodError('stopped_by_user', 'the user stopped computer use and took the permission back; do not try again before they allow it'))
    this.halt = Promise.withResolvers<never>()
    this.halt.promise.catch(() => {})
    this.app.messages.tell({ title: text('computer.stopped'), detail: text('computer.stopped_hint', { name: titles.join(', ') }), tone: 'ok' })
    this.settle()
  }

  private begin(id: string): () => void {
    const user = this.users.get(id) ?? { running: 0, timer: null }
    if (user.timer) clearTimeout(user.timer)
    user.timer = null
    user.running++
    this.users.set(id, user)
    this.settle()
    return () => {
      user.running--
      if (user.running > 0 || this.users.get(id) !== user) return
      user.timer = setTimeout(() => {
        this.forget(id)
        this.settle()
      }, LINGER_MS)
    }
  }

  private forget(id: string): void {
    const user = this.users.get(id)
    if (user?.timer) clearTimeout(user.timer)
    this.users.delete(id)
  }

  /** The sign and the key are there exactly while somebody uses the computer. */
  private settle(): void {
    const isUsed = this.users.size > 0
    if (isUsed && !this.sign) {
      this.holdKey()
      this.showSign()
    } else if (!isUsed && this.sign) {
      const { sign } = this
      this.sign = null
      if (!sign.isDestroyed()) sign.close()
      if (this.key) globalShortcut.unregister(this.key)
      this.key = null
    }
    this.emit('change')
  }

  private holdKey(): void {
    const [chord] = this.app.keys.chordsOf('computer.stop')
    if (!chord) return
    const key = accelerator(chord)
    try {
      if (globalShortcut.register(key, () => this.stop())) this.key = key
    } catch (e) {
      logWarn(`computer use: ${key} cannot be taken: ${reason(e)}`)
    }
  }

  private showSign(): void {
    const { look } = this.app.prefs.get()
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const sign = openWindow({
      view: 'sign', look, blur: false, quietly: true, width: SIGN_WIDTH, height: SIGN_HEIGHT, minWidth: 0, minHeight: 0, x: Math.round(workArea.x + (workArea.width - SIGN_WIDTH) / 2), y: workArea.y + SIGN_TOP,
      title: text('computer.sign_title')
    })
    sign.setAlwaysOnTop(true, 'screen-saver')
    sign.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    this.sign = sign
    // Closed by the system or a crash: it comes back, as nobody may use the computer without it.
    sign.once('closed', () => {
      if (this.sign !== sign) return
      this.sign = null
      if (this.users.size) this.stop()
    })
  }

  private describe(id: string): { root: string; id: string; title: string } {
    for (const { root } of this.app.workspaces.all()) {
      const run = this.app.sessions.run(root, id)
      if (run) return { root, id, title: run.title }
    }
    return { root: '', id, title: text('computer.a_session') }
  }

  /** Once for each session: the user learns what it wanted, and where they can allow it. */
  private tellOfRefusal(id: string): void {
    if (!id || this.refused.has(id) || !computer.supported()) return
    this.refused.add(id)
    this.app.messages.tell({ title: text('computer.wants', { name: this.describe(id).title }), detail: text('computer.wants_hint') })
    this.emit('change')
  }

  close(): void {
    for (const id of [...this.users.keys()]) this.forget(id)
    if (this.key) globalShortcut.unregister(this.key)
    computer.stopNow()
  }
}
