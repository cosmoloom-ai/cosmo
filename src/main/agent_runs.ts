import * as accounts from '../core/accounts'
import { Accounts } from '../core/accounts'
import * as auth from '../core/agent_auth'
import { AppConfig } from '../core/config'
import * as home from '../core/home'
import { newId } from '../core/model'
import { type AgentKind, AgentKind as Kind, AgentSpec } from '../core/providers'
import { TermSession, type Viewer, type ViewMessage } from '../core/term'
import { Emitter } from '../core/util/emitter'
import { type AgentRun, type AgentRunState, type AuthAction, RUN_SIZE } from '../shared/agents'
import type { Settings } from './settings'
import { text } from './text'

interface Entry {
  run: AgentRun
  account: string | null
  terminal: TermSession
}


/** The commands of agents the user follows in a small terminal: signing in and out, installing one. Each ends with its panel. */
export class AgentRuns extends Emitter<{ change: string }> {
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly settings: Settings,
    /** A command is over: the agent may be there now, or signed in. */
    private readonly over: (run: AgentRun & { agent: AgentKind }, account: string | null) => void
  ) {
    super()
  }

  async signIn(kind: AgentKind, what: AuthAction, account: string | null): Promise<AgentRun> {
    const saved = Accounts.get(accounts.get(), account)
    if (saved) await accounts.prepareHome(saved)
    const way = auth.launch(AppConfig.provider(this.settings.get(), kind), what, account)
    if (!way) throw new Error(text('login.unsupported', { agent: Kind.label(kind) }))
    return this.open({ kind, name: Kind.label(kind), what, account, type: way.in_agent, program: way.program, args: way.args, env: way.env })
  }

  /** Runs the install command the agent's documentation gives. */
  install(kind: AgentKind): AgentRun {
    const command = AgentSpec.installHint(Kind.spec(kind))
    if (!command) throw new Error(text('agents.install_from', { url: Kind.spec(kind).homepage }))
    const [program, args]: [string, string[]] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', command]] : ['/bin/sh', ['-c', command]]
    return this.open({ kind, name: Kind.label(kind), what: 'install', account: null, type: null, program, args, env: [] })
  }

  /** The sign-in of another tool. */
  tool(name: string, args: string[]): AgentRun {
    return this.open({ kind: null, name, what: 'login', account: null, type: null, program: name, args, env: [] })
  }

  private open({ kind, name, what, account, type, program, args, env }: Pick<AgentRun, 'name' | 'what' | 'type'> & { kind: AgentKind | null; account: string | null; program: string; args: string[]; env: [string, string][] }): AgentRun {
    // Outside any project: an agent reads the settings of the folder it starts in.
    const terminal = TermSession.spawn(program, args, home.dir(), env, ...RUN_SIZE)
    const run: AgentRun = { id: newId('run'), agent: kind, name, what, type }
    this.entries.set(run.id, { run, account, terminal })
    terminal.on('change', () => this.emit('change', run.id))
    terminal.on('exit', () => {
      this.emit('change', run.id)
      // Not when the panel closed: `end` tells of it then.
      if (this.entries.has(run.id)) this.ended(run, account)
    })
    return run
  }

  private ended(run: AgentRun, account: string | null): void {
    if (run.agent !== null) this.over({ ...run, agent: run.agent }, account)
  }

  private of(id: string): Entry {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`no command ${id}`)
    return entry
  }

  state(id: string): AgentRunState | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    const { terminal, run } = entry
    const ended = terminal.tryWait()
    const seen = run.what === 'install' || run.what === 'logout' ? { url: null, code: null } : auth.scan(terminal.lines(), terminal.size()[0])
    return { ...seen, running: ended === null, ok: ended === true }
  }

  attach(id: string, send: (message: ViewMessage) => void): Viewer {
    return this.of(id).terminal.attach(send)
  }

  input(id: string, data: string | Uint8Array): void {
    this.of(id).terminal.input(data)
  }

  /** Types the slash command that signs in, for an agent that has no command for it. */
  type(id: string): void {
    const { terminal, run } = this.of(id)
    if (run.type) terminal.sendMessage(run.type)
  }

  /** The panel closed. A command that still runs is ended. */
  async end(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    const { terminal, run, account } = entry
    const running = terminal.tryWait() === null
    if (running) await terminal.kill()
    terminal.forget()
    // An agent that signs in inside itself does not end by itself.
    if (running) this.ended(run, account)
  }

  async endAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.end(id)))
  }
}
