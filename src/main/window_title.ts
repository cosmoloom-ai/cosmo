import { RunState } from '../core/orchestrator'
import { currentBranch } from '../core/git'
import { AgentKind } from '../core/providers'
import { coalesce } from '../core/util/timing'
import { fill } from '../shared/fill'
import type { App } from './app'

const NAME = 'Cosmo'
/** What is on screen changes in bursts; the title follows within this. */
const SOON_MS = 100
const LATEST_MS = 500

/** The user's template with what is on screen filled in. Separators around what is empty go; so does a title that is nothing else. */
export function titleOf(template: string, values: { workspace: string; branch: string; agent: string; needs: number }): string {
  const filled = fill(template.replaceAll('{{', '\u0001').replaceAll('}}', '\u0002'), values).replaceAll('\u0001', '{').replaceAll('\u0002', '}')
  const parts = filled.trim().split(/\s+/).filter((part, i, all) => !(isSeparator(part) && (i === 0 || i === all.length - 1 || isSeparator(all[i - 1]!))))
  while (parts.length && isSeparator(parts.at(-1)!)) parts.pop()
  return parts.join(' ') || NAME
}
const isSeparator = (part: string): boolean => /^[·\-–—:|]+$/.test(part)

/** The title of the main window, as the system shows it: in its switcher, the taskbar, the Window menu. */
export class WindowTitle {
  /** A title somebody gave the window from outside (`cosmo window title`): it stands instead of the template. */
  private own: string | null = null
  private asked = 0
  private readonly update = coalesce(() => void this.show(), SOON_MS, LATEST_MS)

  constructor(private readonly app: App) {
    app.window.on('open', (window) => {
      window.on('page-title-updated', (event) => event.preventDefault())
      this.update()
    })
    app.prefs.on('change', this.update)
    app.workspaces.on('change', this.update)
    app.sessions.on('change', this.update)
    app.sessions.on('screen', this.update)
  }

  set(title: string | null): void {
    this.own = title?.trim() || null
    void this.show()
  }

  private async show(): Promise<void> {
    const mine = ++this.asked
    const title = this.own ?? (await this.fromTemplate())
    // A later one is on its way.
    if (mine === this.asked) this.app.window.current?.setTitle(title)
  }

  private async fromTemplate(): Promise<string> {
    const { app } = this
    const template = app.prefs.get().window_title.trim()
    if (!template) return NAME
    const root = app.workspaces.list().active
    const open = root ? app.workspaces.find(root) : null
    const seen = app.sessions.onScreen
    const run = seen && seen.root === root ? app.sessions.run(seen.root, seen.id) : null
    const branch = open && template.includes('{branch}') ? ((await currentBranch(run?.cwd || open.root).catch(() => null)) ?? '') : ''
    const needs = app.sessions.all().flatMap(({ orchestrator }) => orchestrator.runs()).filter(({ state }) => RunState.needsYou(state)).length
    return titleOf(template, { workspace: open ? app.prefs.get().sidebar.ws_names[open.root] || open.ws.name() : '', branch, agent: run ? AgentKind.label(run.agent) : '', needs })
  }
}
