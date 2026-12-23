import path from 'node:path'
import { nativeTheme } from 'electron'
import { load, type Run } from '../core/automations'
import { takeWarnings } from '../core/config'
import { reasonText, setLocale } from '../core/i18n'
import * as forwards from '../core/remote/forwards'
import { damaged } from '../core/store'
import * as term from '../core/term'
import type { QuitHow } from '../shared/quitting'
import { FLOATING } from '../shared/terminals'
import { keepAwake } from './keep_awake'
import { Agents } from './agents'
import { runAutomations } from './automations'
import { Browsers } from './browser'
import { ComputerUse } from './computer_use'
import { Control } from './control'
import { Emulators } from './emulators'
import { Files } from './files'
import { Git } from './git'
import { tellOfChecks } from './git/check_news'
import { KeyBindings } from './keys'
import { Machines } from './machines'
import { MainWindow } from './main_window'
import { Missions } from './missions'
import { Messages } from './messages'
import { createNotices, followWorkspaces, showBadge } from './notify'
import { Plugins } from './plugins'
import { PopOuts } from './pop_outs'
import { Ports } from './ports'
import { PrefsFile } from './prefs_file'
import { Quitting } from './quitting'
import { Sessions } from './sessions'
import { Settings } from './settings'
import { Terminals } from './terminals'
import { tellOfTerminals } from './terminals/notices'
import { text } from './text'
import { createUpdater } from './updates'
import { Voice } from './voice'
import { WindowTitle } from './window_title'
import { Workspaces } from './workspaces'

/** What the whole app shares: each service is one field, and features are written against it. */
export class App {
  readonly messages = new Messages()
  readonly prefs = new PrefsFile()
  readonly settings = new Settings()
  readonly keys = new KeyBindings()
  readonly updater = createUpdater(this.prefs, this.messages)
  readonly agents = new Agents(this.settings)
  readonly sessions = new Sessions(this.settings)
  readonly missions = new Missions(this.settings, this.sessions)
  readonly terminals = new Terminals(this.settings, this.prefs, this.sessions)
  readonly files: Files = new Files(this.messages, () => this.workspaces)
  readonly window = new MainWindow(this.prefs)
  readonly browsers: Browsers = new Browsers(this)
  readonly workspaces: Workspaces = new Workspaces(this.prefs, this.settings, this.messages, [this.sessions, this.missions, this.terminals, this.files, this.browsers])
  readonly plugins = new Plugins(this.workspaces)
  readonly git = new Git(this.workspaces, this.sessions, this.settings)
  readonly machines = new Machines(this.workspaces, this.terminals)
  readonly ports = new Ports(this)
  readonly title = new WindowTitle(this)
  readonly notices = createNotices(this.prefs, this.sessions, this.missions, () => this.workspaces, this.window)
  readonly voice = new Voice(this.prefs, this.messages)
  readonly emulators = new Emulators(() => this.sessions.inFront)
  readonly computerUse = new ComputerUse(this)
  readonly automations = runAutomations(this.workspaces, this.sessions, this.notices)
  readonly quitting = new Quitting(this)
  readonly popOuts = new PopOuts(this)
  readonly control = new Control(this)

  constructor() {
    this.applySettings()
    this.settings.on('change', () => this.applySettings())
    keepAwake(this.prefs, this.sessions)
    followWorkspaces(this.notices, this.workspaces)
    showBadge(this.sessions, this.workspaces)
    tellOfTerminals(this.terminals, this.notices)
    tellOfChecks(this.git, this.messages)
    this.window.on('page', (shown) => this.notices.showsMission(shown?.page.place === 'mission' ? { root: shown.root, id: shown.page.id } : null))
    damaged.on('file', ({ file, kept }) => this.messages.tell({ title: text('store.damaged', { name: path.basename(file) }), detail: text('store.damaged_kept', { kept: path.basename(kept) }), tone: 'err' }))
    this.tellProblems()
  }

  /** The language and light or dark: the windows follow the system's choice, which this sets for the app. */
  private applySettings(): void {
    const { locale, theme, keep_running_in_background } = this.settings.get()
    setLocale(locale)
    term.setBackground(keep_running_in_background)
    if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme
  }

  /** Reads all files with settings again; what is wrong in them. */
  reloadConfig(): string[] {
    this.settings.reload()
    this.prefs.reload()
    this.keys.reload()
    return this.tellProblems()
  }

  /** Runs an automation now, whatever its schedule and its check say. `rerunOf`: the run it repeats. */
  runAutomation(id: string, rerunOf: string | null): Promise<Run> {
    // One that was saved a moment ago may not have been read yet.
    if (!this.automations.book.get(id)) this.automations.book = load()
    return this.automations.runNow(id, rerunOf)
  }

  /** Values in the files that were not valid, so the user knows why a setting does not hold. */
  private tellProblems(): string[] {
    const problems = [...takeWarnings().map(reasonText), ...this.prefs.warnings.splice(0), ...this.keys.problems()]
    if (problems.length > 0) this.messages.tell({ title: text('config.warnings', { list: problems.join(' · ') }), tone: 'err' })
    return problems
  }

  /** What runs now: agents, and terminals beside them. */
  running(): { agents: number; terminals: number } {
    const all = this.sessions.all().map(({ orchestrator }) => orchestrator)
    const inTerminals = all.flatMap((orchestrator) => orchestrator.runs().filter(({ id }) => orchestrator.terminal(id))).length
    return { agents: all.reduce((n, orchestrator) => n + orchestrator.liveCount(), 0), terminals: Math.max(0, term.liveCount() - inTerminals) }
  }

  /** Lets go of what the system holds for the app. `leave`: what runs in the background core goes on. False: programs are still dying. */
  async close(how: QuitHow): Promise<boolean> {
    this.automations.stop()
    this.control.close()
    this.notices.close()
    this.voice.close()
    this.computerUse.close()
    this.popOuts.end()
    await Promise.all([this.agents.runs.endAll(), this.plugins.close()])
    const left = how === 'leave' ? 'leave' : 'stop'
    await Promise.all([this.workspaces.releaseAll(left), this.terminals.close(FLOATING, left)])
    forwards.stopAll()
    return how === 'completely' ? term.quitCompletely() : term.killAll()
  }
}
