import { folder, program } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { expect, onTestFinished } from 'vitest'
import { AppConfig } from '../../../src/core/config'
import { newId } from '../../../src/core/model'
import { Orchestrator, RunSpec, type RunState } from '../../../src/core/orchestrator'
import { Run } from '../../../src/core/orchestrator/run'
import { AgentKind } from '../../../src/core/providers'
import { Chat, type ChatItem, type ChatOp, type Signal, type SourceReader } from '../../../src/core/session'
import type { Activity, TermSession } from '../../../src/core/term'
import { Emitter } from '../../../src/core/util/emitter'
import { Workspace } from '../../../src/core/workspace'

/** The terminal of an agent that is not there: the test says what is on its screen, and sees what Cosmo typed. */
export class Screen extends Emitter<{ change: void; exit: void }> {
  /** What is typed into it, prompts whole. */
  readonly typed: string[] = []
  text: string[] = ['❯ ']
  activity: Activity = 'idle'
  /** Milliseconds without output. */
  quiet = 60_000
  gone = false
  kept = false
  /** Its program: none, unless the test has one. */
  process = -1
  private ended: boolean | null = null

  /** The agent draws. */
  show(activity: Activity, ...text: string[]): void {
    this.activity = activity
    if (text.length > 0) this.text = text
    this.emit('change')
  }

  /** The program ends. */
  exit(ok: boolean): void {
    this.ended = ok
    this.emit('exit')
  }

  reading = (): [Activity, boolean] => [this.activity, true]
  lines = (): string[] => this.text
  asks = (): boolean => this.activity === 'blocked'
  showsComposer = (): boolean => this.activity === 'idle'
  quietFor = (): number => this.quiet
  age = (): number => this.quiet
  tryWait = (): boolean | null => this.ended
  lost = (): boolean => this.gone
  isKept = (): boolean => this.kept
  pid = (): number => this.process
  sendPrompt = (text: string): void => void this.typed.push(text)
  write = (keys: string): void => void this.typed.push(keys)
  kill = (): void => {
    if (this.ended === null) queueMicrotask(() => this.exit(false))
  }
  setAgent = (): void => {}
  forget = (): void => {}
  detach = (): void => {}
}

/** Shows a prompt and does nothing. */
const RESTS = `process.stdout.write('❯ '); setInterval(() => {}, 1000)`

/** Settings in which every agent is a stand-in: a test must never start one of the user's. */
export function settings(agent = program('agent', RESTS)): AppConfig {
  const config = AppConfig.default()
  // The stand-ins draw on a terminal; those that Cosmo is connected to have tests of their own.
  for (const kind of AgentKind.all()) Object.assign(AppConfig.providerMut(config, kind), { command: agent, in_terminal: true })
  return config
}

/** The orchestrator of a workspace, ended with the test. */
export async function open(root = folder('ws'), config = settings()): Promise<Orchestrator> {
  const workspace = Workspace.open(root)
  const orchestrator = await Orchestrator.open(workspace, config)
  // As the app does.
  const clock = setInterval(() => orchestrator.tick(), 1000)
  onTestFinished(async () => {
    clearInterval(clock)
    await orchestrator.shutdown()
    // It writes its skills beside; the folder is removed after this.
    await workspace.ready
  })
  return orchestrator
}

/** Its parts, for what a test does in an agent's place. */
export const sessionsOf = (o: Orchestrator): Orchestrator['sessions'] => o['sessions']
export const runOf = (o: Orchestrator, id: string): Run => sessionsOf(o).need(id)

export interface Agent {
  id: string
  run: Run
  screen: Screen
  /** Its records or hooks say something. */
  says(...signals: Signal[]): void
  writes(...ops: ChatOp[]): void
}

export interface Seat extends Partial<Pick<RunSpec, 'parent' | 'plain' | 'crew_id' | 'task_id' | 'is_leader' | 'title'>> {
  state?: RunState
  agent?: AgentKind
  role?: string
  chat?: Chat
}

/** A session whose agent is up, with a terminal and records in the test's hands. */
export function addAgent(o: Orchestrator, { state = 'idle', agent = 'claude_code', role, chat = new Chat(), ...more }: Seat = {}): Agent {
  const { parent = null } = more
  const base = RunSpec.default()
  const seat = { ...base.seat, agent, role: role ?? (parent === null ? 'lead' : 'claude') }
  const spec: RunSpec = { ...base, title: 't', plain: parent === null, ...more, seat }
  const run = Run.create(newId('r'), spec, o.workspace.root, chat)
  const screen = new Screen()
  const { proc } = run
  let heard: Parameters<SourceReader['start']>[0] = () => {}
  const reader: Partial<SourceReader> = { start: (listener) => void (heard = listener), stop: () => {}, finish: async () => {}, position: () => run.source }
  Object.assign(proc, { launched: true, ready: true, opens_turn: false, hooks_active: agent === 'claude_code', term: screen as unknown as TermSession, reader })
  if (state === 'working') proc.in_turn = true
  if (state === 'working') screen.activity = 'working'
  sessionsOf(o).add(run)
  sessionsOf(o).setState(run, state)
  o['follower'].attach(run, proc)
  return { id: run.id, run, screen, says: (...signals) => heard([], signals), writes: (...ops) => heard(ops, []) }
}

/** An ended session, as a restart finds it. */
export function addEnded(o: Orchestrator, state: RunState = 'stopped', more: Seat = {}): Run {
  const { run } = addAgent(o, { ...more, state: 'idle' })
  run.proc.term = null
  run.proc.detach()
  sessionsOf(o).setState(run, state)
  return run
}

/** Give a session a transcript its agent could resume. */
export function withTranscript(run: Run, lines: readonly object[] = [{ type: 'summary' }]): string {
  const session = '0b70fa4c-ff1e-4bb6-bbe2-ede92377ef40'
  const file = path.join(folder('transcripts'), `${session}.jsonl`)
  fs.writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
  run.info.session = session
  run.source = [file, 0]
  return file
}

/** Wait until `read` gives what is expected; the time is only there to end a test that fails. */
export const eventually = <T>(read: () => T) => expect.poll(read, { timeout: 15_000, interval: 10 })

export const itemsOf = (o: Orchestrator, id: string): ChatItem[] => o.chat(id)!.entries.map(({ item }) => item)
export const stateOf = (o: Orchestrator, id: string): RunState => o.run(id)!.state
/** Let everything that is due now happen. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))
