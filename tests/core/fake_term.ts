import { Reports } from '../../src/core/agent_report'
import type { RuleSet } from '../../src/core/detect'
import { Emitter } from '../../src/core/util/emitter'

/** A terminal without a program: tests say what it prints and when it ends. */
export class FakeSession extends Emitter<{ change: void; exit: boolean }> {
  /** What was typed and pasted into it, in order. */
  readonly got: string[] = []
  shows = 'screen'
  activity: ['working' | 'blocked' | 'idle', boolean] = ['idle', true]
  killed = false
  forgotten = false
  gone = false
  rules: RuleSet | null = null
  private ended: boolean | null = null
  private printed: number | null = null
  private readonly told = new Reports()

  constructor(
    readonly key: string | null,
    readonly args: unknown[] = [],
    readonly number = 1
  ) {
    super()
  }

  print(text = ''): void {
    this.shows += text
    this.printed = performance.now()
    this.emit('change')
  }

  /** Its program ended; `lost`: with the background core. */
  end(lost = false): void {
    this.ended = !lost
    this.gone = lost
    this.emit('exit', !lost)
  }

  input = (typed: Uint8Array | string): void => void this.got.push(String(typed))
  paste = (text: string): void => void this.got.push(`paste ${text}`)
  sendMessage = (text: string): void => void this.got.push(`message ${text}`)
  async kill(): Promise<void> {
    await core.ending
    this.killed = true
  }
  forget = (): void => void (this.forgotten = true)
  tryWait = (): boolean | null => this.ended
  lost = (): boolean => this.gone
  isKept = (): boolean => this.key !== null
  pid = (): number => this.number
  quietFor = (): number | null => this.printed && performance.now() - this.printed
  snapshot = (): Buffer => Buffer.from(this.shows)
  reading = (): [string, boolean] => this.activity
  reports = (): Reports => this.told
  setManifest = (rules: RuleSet | null): void => void (this.rules = rules)
  withReports<T>(change: (reports: Reports) => T): T {
    const answer = change(this.told)
    this.emit('change')
    return answer
  }
}

/** The background core and what was started, in place of `term`. */
export const core = {
  /** Shells that run in the core. */
  running: [] as string[],
  listings: 0,
  /** Starts asked for, also those held back. */
  asked: 0,
  started: [] as FakeSession[],
  live: 0,
  /** Set to hold starts back until it resolves. */
  hold: Promise.resolve() as Promise<unknown>,
  fails: null as string | null,
  /** Set to let shells take their time to end. */
  ending: Promise.resolve() as Promise<unknown>,
  reset(): void {
    Object.assign(core, { running: [], listings: 0, asked: 0, started: [], live: 0, hold: Promise.resolve(), fails: null, ending: Promise.resolve() })
  }
}

async function start(key: string | null, args: unknown[]): Promise<FakeSession> {
  core.asked++
  await core.hold
  if (core.fails) throw new Error(core.fails)
  core.live++
  const session = new FakeSession(key, args, core.started.length + 1)
  core.started.push(session)
  return session
}

export const term = {
  startSize: (): [number, number] => [100, 30],
  liveCount: (): number => core.live,
  TermSession: { spawn: (...args: unknown[]) => start(null, args) },
  spawnKept: (key: string, _meta: unknown, ...args: unknown[]) => start(key, args),
  async keptSessions(): Promise<{ key: string }[]> {
    core.listings++
    await core.hold
    return core.running.map((key) => ({ key }))
  },
  attachKeptListed: ({ key }: { key: string }): FakeSession => new FakeSession(key, ['attached'])
}
