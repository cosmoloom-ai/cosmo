import { folder } from '../core/util/sandbox'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { Draft, type PrecheckResult, type Run, update } from '../../src/core/automations'
import { Emitter } from '../../src/core/util/emitter'
import { runAutomations } from '../../src/main/automations'
import { previewOf, runOf } from '../../src/main/features/automations'
import type { Notices } from '../../src/main/notices'
import type { Sessions } from '../../src/main/sessions'
import type { Workspaces } from '../../src/main/workspaces'

const power = vi.hoisted(() => ({ monitor: null as unknown as EventEmitter }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  power.monitor = new EventEmitter()
  return { powerMonitor: power.monitor }
})
afterEach(() => void vi.useRealTimers())

/** Wednesday, 23 December 2026, 12:00 in UTC. */
const NOON = Date.UTC(2026, 11, 23, 12) / 1000
const times = (rule: string, zone = 'UTC') => previewOf(rule, zone, NOON).next.map((at) => new Date(at * 1000).toISOString().slice(0, 16))

it('says the next three times of a schedule, by the clock of its place, also over a change of that clock', () => {
  expect(times('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0')).toEqual(['2026-12-24T09:00', '2026-12-25T09:00', '2026-12-28T09:00'])
  expect(times('FREQ=DAILY;BYHOUR=9;BYMINUTE=0', 'Europe/Istanbul')[0]).toBe('2026-12-24T06:00')
  expect(times('0 */6 * * *')).toEqual(['2026-12-23T18:00', '2026-12-24T00:00', '2026-12-24T06:00'])
  const march = Date.UTC(2027, 2, 27, 12) / 1000
  expect(previewOf('FREQ=DAILY;BYHOUR=9;BYMINUTE=0', 'Europe/Berlin', march).next.map((at) => new Date(at * 1000).getUTCHours())).toEqual([7, 7, 7])
  expect(previewOf('every day', 'UTC', NOON)).toMatchObject({ next: [], error: 'schedule' })
  expect(previewOf('0 9 * * *', 'Europe/Nowhere', NOON)).toMatchObject({ next: [], error: 'timezone' })
})

it('tells of a run how long it took, and in words why its check stopped it', () => {
  const run = { id: 'a', status: 'finished', trigger: 'manual', scheduled_for: 100, dispatched_at: 110, finished_at: 170, error: null, precheck: null, occurrences: 1, last_occurrence_at: null } as Run
  expect(runOf(run, 'r-1', 'Done')).toMatchObject({ status: 'finished', manual: true, at: 100, took: 60, session: 'r-1', result: 'Done', error: null, output: null })
  const check = { exit_code: 3, timed_out: false, error: null, duration_ms: 2100, stdout: 'nothing open\n', stderr: ' ' } as PrecheckResult
  const gated = { ...run, status: 'gated', trigger: 'scheduled', error: 'The precheck exited with code 3.', occurrences: 4, last_occurrence_at: 900, precheck: check } as Run
  expect(runOf(gated, null, null)).toMatchObject({ manual: false, at: 900, times: 4, error: 'Its check ended with code 3.', output: 'nothing open\n' })
  expect(runOf({ ...gated, precheck: { ...check, timed_out: true } }, null, null).error).toBe('Its check took longer than 2 s.')
})

it('runs what was due while the computer slept once it wakes, and tells of what did not run', async () => {
  const root = folder('shop')
  const said: Parameters<Notices['say']>[0][] = []
  const workspaces = Object.assign(new Emitter(), { all: () => [{ root }] })
  const sessions = Object.assign(new Emitter(), { all: () => [] })
  vi.useFakeTimers({ now: NOON * 1000 })
  const scheduler = runAutomations(workspaces as unknown as Workspaces, sessions as unknown as Sessions, { say: (one: Parameters<Notices['say']>[0]) => void said.push(one) } as unknown as Notices)
  update((book) => book.create({ ...Draft.default(), enabled: true, name: 'Audit', prompt: 'Look', agent: 'codex', workspace: root, schedule: 'FREQ=DAILY;BYHOUR=13;BYMINUTE=0', timezone: 'UTC', missed_run_grace_minutes: 60 }, NOON))
  scheduler.start()
  await vi.advanceTimersByTimeAsync(1000)
  expect(scheduler.book.automations.map(({ next_run_at }) => next_run_at)).toEqual([NOON + 3600])
  expect(said).toEqual([])
  // Three hours of sleep: no timer ran. Too late for this one, by what the user allowed.
  vi.setSystemTime((NOON + 3 * 3600) * 1000)
  power.monitor.emit('resume')
  await vi.advanceTimersByTimeAsync(1000)
  expect(said).toMatchObject([{ title: 'Audit', text: 'Cosmo was not open at that time.', kind: 'failed', root }])
  expect(scheduler.book.automations[0]!.next_run_at).toBe(NOON + 25 * 3600)
  // The same is not told again.
  power.monitor.emit('resume')
  await vi.advanceTimersByTimeAsync(1000)
  expect(said).toHaveLength(1)
  scheduler.stop()
})
