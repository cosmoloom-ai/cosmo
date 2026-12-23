import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folder } from '../util/sandbox'
import { Draft, file, load, update, type Automation, type Run } from '../../../src/core/automations'
import { Scheduler, type Sessions } from '../../../src/core/automations/scheduler'
import type { RunSpec, RunState } from '../../../src/core/orchestrator/types'

const others = vi.hoisted(() => ({ workspaces: [] as string[] }))
vi.mock('../../../src/core/control', () => ({ instances: async () => [{ pid: process.pid + 1, workspaces: others.workspaces }] }))

/** The sessions of an open workspace, without agents. */
class FakeSessions implements Sessions {
  readonly started: { spec: RunSpec; args: string[] }[] = []
  readonly sent: [string, string][] = []
  readonly list: { id: string; state: RunState; starting: boolean; cwd: string }[] = []
  onStart = (): void => {}
  runs = () => this.list
  startWithArgs(spec: RunSpec, args: string[]): string {
    this.started.push({ spec, args })
    this.onStart()
    const id = `run-${this.started.length}`
    this.list.push({ id, state: 'working', starting: false, cwd: spec.cwd ?? '/new/worktree' })
    return id
  }
  sendToSession = (id: string, text: string): void => void this.sent.push([id, text])
}

const START = Date.parse('2026-12-09T10:00:00Z')
const HOUR = 3600
let config: string
let workspace: string
let sessions: FakeSessions
let open: string[]
let scheduler: Scheduler
const events: string[] = []

beforeEach(() => {
  config = folder()
  process.env.COSMO_CONFIG_DIR = path.join(config, 'config')
  workspace = path.join(config, 'shop')
  fs.mkdirSync(workspace)
  others.workspaces = []
  events.length = 0
  sessions = new FakeSessions()
  open = [workspace]
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  scheduler = new Scheduler({ roots: () => open, sessions: () => sessions })
  scheduler.on('started', ({ automation, run }) => events.push(`${automation.name} started ${run.session}`))
  scheduler.on('problem', (why) => events.push(why))
})
afterEach(() => {
  scheduler.stop()
  vi.useRealTimers()
})

const add = (over: Partial<Draft> = {}): Automation =>
  update((book) => book.create({ ...Draft.default(), name: 'Triage', prompt: 'Look', workspace, schedule: 'FREQ=HOURLY;BYMINUTE=0', timezone: 'UTC', enabled: true, ...over }, Date.now() / 1000))

/** What happens when the clock is `hours` (and `seconds`) after 10:00. */
async function lookAt(hours: number, seconds = 0): Promise<Run[]> {
  vi.setSystemTime(START + (hours * HOUR + seconds) * 1000)
  scheduler.check()
  await scheduler.settled()
  return load().runs
}
const told = (runs: Run[]): [string, string | null, number][] => runs.map((r) => [r.status, r.error, r.occurrences])

describe('a slot', () => {
  it('starts a session in the workspace, once', async () => {
    const { id } = add({ model: 'opus', extra_args: '--effort high' })
    scheduler.start()
    expect(await lookAt(0.9)).toEqual([])
    const [run] = await lookAt(1, 2)
    expect(run).toMatchObject({ status: 'running', trigger: 'scheduled', scheduled_for: START / 1000 + HOUR, session: 'run-1', cwd: workspace, dispatched_at: START / 1000 + HOUR + 2 })
    expect(sessions.started).toMatchObject([{ args: ['--effort', 'high'], spec: { title: 'Triage', prompt: 'Look', placement: 'main', cwd: workspace, plain: true, is_leader: true, seat: { agent: 'claude_code', model: 'opus', permission: 'inherit' } } }])
    expect(events).toEqual(['Triage started run-1'])
    expect(load().get(id)).toMatchObject({ next_run_at: START / 1000 + 2 * HOUR, last_run_at: START / 1000 + HOUR + 2 })
    await lookAt(1, 5)
    expect(sessions.started).toHaveLength(1)
  })

  it('works in a new worktree when asked to', async () => {
    add({ workspace_mode: 'new_per_run' })
    expect((await lookAt(1))[0]).toMatchObject({ status: 'running', cwd: '/new/worktree' })
    expect(sessions.started[0]!.spec).toMatchObject({ placement: 'worktree', cwd: null })
  })

  it('waits for the last run to finish, and says so', async () => {
    add()
    await lookAt(1)
    expect(told(await lookAt(2)).at(-1)).toEqual(['unavailable', 'The last run is still going.', 1])
    expect(told(await lookAt(3)).at(-1)).toEqual(['unavailable', 'The last run is still going.', 2])
    expect(sessions.started).toHaveLength(1)
    sessions.list[0]!.state = 'idle'
    const runs = await lookAt(4)
    expect(runs.map((r) => r.status)).toEqual(['finished', 'unavailable', 'running'])
    expect(sessions.started).toHaveLength(2)
  })

  it('missed for too long is only recorded', async () => {
    add({ missed_run_grace_minutes: 10 })
    expect(told(await lookAt(30, 1500))).toEqual([['missed', 'Cosmo was not open at that time.', 1]])
    expect(sessions.started).toEqual([])
    expect(told(await lookAt(30, 1600))).toHaveLength(1)
  })

  it('of a workspace open nowhere is skipped, of one open in another Cosmo left to that one', async () => {
    const { id } = add()
    open = []
    others.workspaces = [`${workspace}/`]
    expect(await lookAt(1)).toEqual([])
    expect(load().get(id)!.next_run_at).toBe(START / 1000 + HOUR)
    others.workspaces = []
    expect(told(await lookAt(1, 60))).toEqual([['unavailable', 'The workspace is not open in Cosmo.', 1]])
  })

  it('without its folder fails', async () => {
    const gone = path.join(config, 'gone')
    add({ target: gone })
    expect(told(await lookAt(1))).toEqual([['failed', `The folder ${gone} no longer exists.`, 1]])
  })

  it('continues the newest live session of earlier runs', async () => {
    add({ reuse_session: true })
    await lookAt(1)
    sessions.list[0]!.state = 'idle'
    expect((await lookAt(2)).at(-1)).toMatchObject({ status: 'running', session: 'run-1', cwd: workspace })
    expect(sessions.sent).toEqual([['run-1', 'Look']])
    sessions.list[0]!.state = 'stopped'
    await lookAt(3)
    expect(sessions.started).toHaveLength(2)
  })
})

describe('a run', () => {
  it.each<[RunState | null, number, string, string | null]>([
    ['working', 60, 'running', null],
    ['idle', 5, 'running', null],
    ['idle', 10, 'finished', null],
    ['waiting', 60, 'running', null],
    ['done', 1, 'finished', null],
    ['failed', 1, 'finished', 'The agent failed.'],
    [null, 1, 'finished', null]
  ])('whose session is %s after %i s is %s', async (state, seconds, status, error) => {
    add()
    await lookAt(1)
    if (state) sessions.list[0]!.state = state
    else sessions.list.length = 0
    expect((await lookAt(1, seconds))[0]).toMatchObject({ status, error })
  })

  it('of a closed workspace waits until it is open again', async () => {
    add()
    await lookAt(1)
    open = []
    sessions.list.length = 0
    expect((await lookAt(1, 60))[0]!.status).toBe('running')
    open = [workspace]
    expect((await lookAt(1, 70))[0]!.status).toBe('finished')
  })

  it('left starting by a Cosmo that closed is over', async () => {
    const a = add()
    update((book) => void book.newRun(a, 1, 'scheduled', 1))
    expect(told(await lookAt(0))).toEqual([['failed', 'Cosmo closed before the run started.', 1]])
  })

  it('that cannot be saved still counts, and is saved later', async () => {
    add()
    const [there, aside] = [file(), path.join(config, 'aside')]
    sessions.onStart = () => {
      fs.renameSync(there, aside)
      fs.mkdirSync(there)
    }
    vi.setSystemTime(START + HOUR * 1000)
    scheduler.check()
    await scheduler.settled()
    expect(events[0]).toMatch(/could not read/)
    expect(scheduler.book.runs).toMatchObject([{ status: 'running', session: 'run-1' }])
    fs.rmdirSync(there)
    fs.renameSync(aside, there)
    expect(await lookAt(1, 60)).toMatchObject([{ status: 'running', session: 'run-1' }])
    expect(sessions.started).toHaveLength(1)
  })
})

// Its commands are written for sh.
describe.skipIf(process.platform === 'win32')('a precheck', () => {
  it('decides, and another slot waits while it runs', async () => {
    const go = path.join(config, 'go')
    add({ precheck: { command: `while [ ! -e '${go}' ]; do sleep 0.02; done; echo ok`, timeout_secs: 20 } })
    expect((await lookAt(1))[0]!.status).toBe('starting')
    expect(told(await lookAt(2))).toEqual([['starting', null, 1], ['unavailable', 'An earlier run is still starting.', 1]])
    expect(sessions.started).toEqual([])
    fs.writeFileSync(go, '')
    await vi.waitFor(() => expect(sessions.started).toHaveLength(1), 10_000)
    expect(load().runs[0]).toMatchObject({ status: 'running', precheck: { exit_code: 0, stdout: 'ok\n' } })
  })

  it('that says no keeps the run from starting', async () => {
    add({ precheck: { command: 'exit 3', timeout_secs: 20 } })
    await lookAt(1)
    await vi.waitFor(() => expect(told(load().runs)).toEqual([['gated', 'The precheck exited with code 3.', 1]]), 10_000)
    expect(sessions.started).toEqual([])
  })

  it('of an automation removed meanwhile starts nothing', async () => {
    const go = path.join(config, 'go')
    const { id } = add({ precheck: { command: `while [ ! -e '${go}' ]; do sleep 0.02; done; touch '${go}2'`, timeout_secs: 20 } })
    await lookAt(1)
    update((book) => book.remove(id))
    fs.writeFileSync(go, '')
    await vi.waitFor(() => expect(fs.existsSync(`${go}2`)).toBe(true), 10_000)
    await vi.waitFor(() => expect((scheduler as unknown as { checking: Set<string> }).checking.size).toBe(0), 10_000)
    expect([sessions.started, load().runs]).toEqual([[], []])
  })
})

describe('run now', () => {
  it('starts at once, paused or not, without the precheck', async () => {
    const { id } = add({ enabled: false, precheck: { command: 'exit 1', timeout_secs: 5 } })
    scheduler.start()
    const run = await scheduler.runNow(id, 'arun-before')
    expect(run).toMatchObject({ status: 'running', trigger: 'manual', session: 'run-1', rerun_of: 'arun-before' })
    expect(load().runs).toEqual([run])
    expect(events).toEqual([])
  })

  it('says why it cannot', async () => {
    const { id } = add()
    scheduler.start()
    await expect(scheduler.runNow('auto-none')).rejects.toThrow('No automation auto-none.')
    open = []
    await expect(scheduler.runNow(id)).rejects.toThrow('The workspace is not open in Cosmo.')
    others.workspaces = [workspace]
    await expect(scheduler.runNow(id)).rejects.toThrow('open in another Cosmo window')
    expect(load().runs.map((r) => r.status)).toEqual(['failed', 'failed'])
  })
})

describe('the timer', () => {
  it('waits for the next slot instead of looking now and then', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: START })
    add({ schedule: 'FREQ=HOURLY;BYMINUTE=5' })
    add({ schedule: 'FREQ=HOURLY;BYMINUTE=30' })
    const looks = vi.spyOn(scheduler, 'check')
    scheduler.start()
    await vi.advanceTimersByTimeAsync(299_000)
    expect(sessions.started).toHaveLength(0)
    // At the start, a moment later, and when the system tells of the file.
    expect(looks.mock.calls.length).toBeLessThan(6)
    await vi.advanceTimersByTimeAsync(1000)
    await scheduler.settled()
    expect(sessions.started).toHaveLength(1)
    scheduler.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not set when nothing is planned', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: START })
    add({ enabled: false })
    const looks = vi.spyOn(scheduler, 'check')
    scheduler.start()
    await vi.advanceTimersByTimeAsync(24 * HOUR * 1000)
    expect(looks.mock.calls.length).toBeLessThan(6)
  })
})

it('hears of changes the command makes to the file', async () => {
  scheduler.start()
  await scheduler.settled()
  const { id } = add()
  await vi.waitFor(() => expect(scheduler.book.get(id)).not.toBeNull(), 10_000)
})
