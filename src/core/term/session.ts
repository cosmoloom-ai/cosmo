import { Reports } from '../agent_report'
import { type Explained, explain, forAgent, latest, type RuleSet } from '../detect'
import { sleep } from '../util/async'
import type { ProgramState, Theme, Vt } from '../vt'
import type { ViewMessage } from '../vt/view'
import { type Activity, decide, isComposerLine, promptText, screenAsks, type Signals, titleActivity } from './activity'
import { prepare } from './command'
import { LocalTerminal } from './local'
import * as registry from './registry'
import type { Terminal, TerminalEvents } from './terminal'
import type { Viewer } from './viewer'

/** Enter comes this long after a message: the agent has taken the paste by then. */
const ENTER_AFTER_MS = 120
/** A cell's size in pixels while no window has said it. */
const CELL = [8, 16] as const

const AT_REST = new Set<ProgramState>(['idle', 'done', 'error'])
const activityOf = (state: ProgramState): Activity => (AT_REST.has(state) ? 'idle' : (state as Activity))

let laidOut: [number, number] = [120, 36]

/** The size a new terminal starts with: that of the last one shown, so that its program does not draw twice. */
export const startSize = (): [number, number] => [Math.max(laidOut[0], 60), Math.max(laidOut[1], 12)]

/** What the terminal says about its agent, before it is weighed. */
interface Said {
  revision: number
  rules: RuleSet | null
  report: Activity | null
  status: Activity | null
  /** `hold`: the screen says nothing now, what was true before still is. */
  screen: Activity | 'hold' | null
  title: Activity | null
}

/** A program in a terminal, with what is known of the agent in it. Everything is answered from memory. */
export class TermSession {
  private readonly born: number
  private readonly told = new Reports()
  private rules: RuleSet | null = null
  private said: Said | null = null
  /** The activity of the last reading. */
  private last: Activity = 'idle'
  private typing: Promise<void> = Promise.resolve()

  private constructor(
    private readonly terminal: Terminal,
    /** Its name in the background core; null: it runs in this process. */
    readonly key: string | null,
    started: number
  ) {
    this.born = performance.now() - Math.max(Date.now() - started, 0)
    registry.add(this)
  }

  /** Start `program` in a terminal of this process: it ends with the app. Throws when it cannot be started. */
  static spawn(
    program: string,
    args: readonly string[],
    cwd: string,
    env: readonly (readonly [string, string])[],
    cols: number,
    rows: number,
    history: Uint8Array | null = null
  ): TermSession {
    return new TermSession(new LocalTerminal(prepare(program, args, cwd, env), { cols, rows, history }), null, Date.now())
  }

  /** A session of the background core. `started`: Unix milliseconds. */
  static kept(terminal: Terminal, key: string, started: number): TermSession {
    return new TermSession(terminal, key, started)
  }

  /** `change`: the screen or the state may have changed. `exit`: the program ended, after its last output. Returns how to stop. */
  on<K extends keyof TerminalEvents>(event: K, listener: (value: TerminalEvents[K]) => void): () => void {
    return this.terminal.on(event, listener)
  }

  // What a window needs.

  /**
   * Show the terminal: `send` gets the screen, then the output, new sizes and the end, in order. `viewer.ack(message.seq)` says that
   * an output or a screen was read and asks for the next; `viewer.detach()` ends it.
   */
  attach(send: (message: ViewMessage) => void): Viewer {
    return this.terminal.attach(send)
  }

  /** The window laid it out: characters, and the pixels one takes (0: not known). */
  resizePx(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    const [width, height] = [Math.max(Math.round(cols), 20), Math.max(Math.round(rows), 5)]
    laidOut = [width, height]
    this.terminal.resize(width, height, cellWidth, cellHeight)
  }

  resize(cols: number, rows: number): void {
    this.resizePx(cols, rows, ...CELL)
  }

  /** Clear history and screen but for the line the cursor is on. False in a full-screen program, which draws its own. */
  clearKeepLine(): boolean {
    if (this.terminal.look.altScreen()) return false
    this.terminal.edit('clear')
    return true
  }

  /** "Reset Terminal": the modes a program that crashed left behind. */
  resetInputModes(): void {
    this.terminal.edit('reset')
  }

  // Input.

  /** Bytes for the program, as they are. Returns at once, also when the program does not read. */
  write(bytes: Uint8Array | string): void {
    if (this.terminal.exited === null && bytes.length) this.terminal.write(typeof bytes === 'string' ? Buffer.from(bytes) : bytes)
  }

  /** What the user typed. */
  input(bytes: Uint8Array | string): void {
    this.write(bytes)
  }

  /** Text as one paste: a line break in it does not send it when the program knows pastes. */
  paste(text: string): void {
    this.write(this.terminal.vt.encodePaste(text))
  }

  /** Paste `text`, then press Enter. Messages sent in quick succession arrive one after the other. */
  sendMessage(text: string): void {
    this.typing = this.typing.then(async () => {
      this.paste(text.replaceAll('\r\n', '\n'))
      await sleep(ENTER_AFTER_MS)
      this.write('\r')
    })
  }

  /** `sendMessage` to an agent: one that ends in a backslash is sent too. */
  sendPrompt(text: string): void {
    this.sendMessage(promptText(text))
  }

  // What it shows.

  /** Read the whole emulator. */
  with<T>(read: (vt: Vt) => T): T {
    return read(this.terminal.vt)
  }

  /** The screen's lines, without blanks and empty lines at the ends; the last whole ones while the program is drawing. */
  lines(): readonly string[] {
    return this.terminal.lines()
  }

  title(): string {
    return this.terminal.look.title()
  }

  /** The folder its shell reported last; null when there is none on this computer. */
  pwd(): string | null {
    return this.terminal.look.pwd()
  }

  size(): [number, number] {
    return this.terminal.look.size()
  }

  /** The bytes that show the terminal as it is again: history, screen, state. */
  snapshot(): Buffer {
    return this.terminal.snapshot()
  }

  /** Moves whenever the screen or the state may have changed. */
  generation(): number {
    return this.terminal.revision
  }

  /** Milliseconds since its last output; null before any. */
  quietFor(): number | null {
    return this.terminal.quietFor()
  }

  // The program.

  pid(): number | null {
    return this.terminal.pid
  }

  /** It runs in the background core and goes on when the app ends. */
  isKept(): boolean {
    return this.key !== null
  }

  /** Milliseconds since the program was started. */
  age(): number {
    return performance.now() - this.born
  }

  /** How the program ended; null while it runs. */
  tryWait(): boolean | null {
    return this.terminal.exited
  }

  /** It did not end by itself: the background core went away and took it along. */
  lost(): boolean {
    return this.terminal.lost
  }

  /** Stop the program and everything it started. Resolves when it was told to; `exit` says when it ended. */
  kill(): Promise<void> {
    return this.terminal.exited === null ? this.terminal.kill() : Promise.resolve()
  }

  /** It is over for good: the background core forgets it too. What it showed last can still be read. */
  forget(): void {
    registry.remove(this)
    this.terminal.forget()
  }

  /** This app lets go of it: it goes on in the background core, or ends when it runs here. */
  detach(): void {
    registry.remove(this)
    this.terminal.detach()
  }

  /** The app's colours changed. */
  setTheme(theme: Theme): void {
    this.terminal.setTheme(theme)
  }

  // The agent in it.

  /** Read the screen with the rules of agent `id` of the catalogue. */
  setAgent(id: string): void {
    this.setManifest(forAgent(id))
  }

  /** Read the screen with `rules` (an agent started by hand was found), or with none. */
  setManifest(rules: RuleSet | null): void {
    this.rules = rules
    this.said = null
  }

  /** What the agent reports about itself. */
  reports(): Reports {
    return this.told
  }

  /** Change that; the terminal counts as changed. */
  withReports<T>(change: (reports: Reports) => T): T {
    try {
      return change(this.told)
    } finally {
      this.terminal.touched()
    }
  }

  /** What the agent does, and whether something shows it (a report, its status, its screen, its title) or it is only a guess. */
  reading(): [Activity, shown: boolean] {
    const signals = this.signals()
    this.last = decide(signals)
    return [this.last, signals.asks || (signals.program ?? signals.screen ?? signals.title) !== null]
  }

  /**
   * A question or a menu on the screen would take what is typed: the agent waits, or (it has just started, and nothing else tells) one
   * its rules do not know shows.
   */
  asks(): boolean {
    const { program, screen, title } = this.signals()
    if (program || screen) return program === 'blocked' || screen === 'blocked'
    return title === 'blocked' || screenAsks(this.lines())
  }

  /** Codex shows a composer that takes text. */
  showsComposer(): boolean {
    return this.lines().some(isComposerLine)
  }

  /** Why the terminal reads as it does with the rules of `label`, and what decided. */
  explain(label: string): Explained {
    const { look } = this.terminal
    const rules = explain(label, { text: this.lines().join('\n'), title: look.title(), progress: look.progress() })
    const explained: Explained = { ...rules, decided_by: this.decidedBy() }
    const holder = this.told.authority()
    if (!holder) return explained
    const { source, agent, state, message, session_id: session } = holder
    const report = { source, agent, state, message, session }
    return { ...explained, verdict: state, report, screen_skipped: "an integration reports this agent's state" }
  }

  private decidedBy(): string {
    const { report, status, screen, title } = this.ask()
    if (report) return 'agent report'
    if (status) return 'program status'
    if (screen) return 'screen rules'
    if (title) return 'window title'
    if (this.rules) return 'known agent at rest'
    return screenAsks(this.lines()) ? 'prompt on screen' : 'output age'
  }

  private signals(): Signals {
    const { report, status, screen, title } = this.ask()
    const program = report ?? status
    return {
      program,
      screen: screen === 'hold' ? this.last : screen,
      title,
      asks: !this.rules && !program && !title && screenAsks(this.lines()),
      known: this.rules !== null,
      quiet: this.quietFor()
    }
  }

  /** What the terminal says. The rules read the screen once for each change. */
  private ask(): Said {
    const { revision, look } = this.terminal
    // Its file may have been edited.
    const rules = this.rules && latest(this.rules)
    if (this.said?.revision === revision && this.said.rules === rules) return this.said
    const [holder, status] = [this.told.authority(), look.programStatus()]
    const verdict = rules?.read({ text: this.lines().join('\n'), title: look.title(), progress: look.progress() })
    this.said = {
      revision,
      rules,
      report: holder && holder.state !== 'unknown' ? holder.state : null,
      status: status && activityOf(status),
      screen: verdict?.hold ? 'hold' : verdict && verdict.state !== 'unknown' ? verdict.state : null,
      title: titleActivity(look.title())
    }
    return this.said
  }
}
