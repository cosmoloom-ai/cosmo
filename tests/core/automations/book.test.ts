import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { folder } from '../util/sandbox'
import {
  agentNamed, Automation, Book, DEFAULT_GRACE_MINUTES, Draft, extraArgs, file, HISTORY_LIMIT, load, precheck, PrecheckResult, Run, RunStatus, schedule, update
} from '../../../src/core/automations'
import { AgentKind } from '../../../src/core/providers'

const at = (iso: string): number => Date.parse(iso) / 1000
const morning = (over: Partial<Draft> = {}): Draft => ({
  ...Draft.default(),
  name: 'Morning triage',
  prompt: 'Look through new issues',
  agent: 'claude_code',
  workspace: '/srv/repo',
  schedule: schedule.buildRrule('daily', 8, 30, 1),
  timezone: 'UTC',
  enabled: true,
  ...over
})

let config: string
beforeEach(() => {
  config = folder('config')
  process.env.COSMO_CONFIG_DIR = config
})

describe('automations', () => {
  it('wait for their next slot', () => {
    const now = at('2026-12-09T10:00Z')
    const a = new Book().create(morning(), now)
    expect(a).toMatchObject({ id: expect.stringMatching(/^auto-/), next_run_at: at('2026-12-10T08:30Z'), missed_run_grace_minutes: DEFAULT_GRACE_MINUTES, enabled: true })
    expect(Automation.folder(a)).toBe('/srv/repo')
    expect(Automation.due(a, now)).toBeNull()
    expect(Automation.due(a, a.next_run_at)).toEqual({ kind: 'run', slot: a.next_run_at })
  })

  it.each<[Partial<Draft>, string]>([
    [{ name: ' ' }, 'a name'],
    [{ prompt: '  ' }, 'the prompt'],
    [{ workspace: '' }, 'the workspace'],
    [{ schedule: 'FREQ=DAILY;COUNT=2' }, "the schedule can't be used: COUNT=2"],
    [{ timezone: 'Mars/Olympus' }, 'time zone'],
    [{ missed_run_grace_minutes: 0 }, 'one minute or more'],
    [{ missed_run_grace_minutes: NaN }, 'one minute or more'],
    [{ extra_args: '--permission-mode bypass' }, "can't be set"],
    [{ extra_args: '--effort high', reuse_session: true }, 'fresh session'],
    [{ reuse_session: true, workspace_mode: 'new_per_run' }, 'existing folder']
  ])('refuse %o', (over, why) => {
    const book = new Book()
    expect(() => book.create(morning(over), 5000)).toThrow(why)
    expect(book.automations).toEqual([])
  })

  it('are tidied', () => {
    const book = new Book()
    const a = book.create(morning({ name: '  Nightly  ', model: 'Default', target: '/srv/repo/', precheck: { command: '  git fetch  ', timeout_secs: 0 } }), 5000)
    expect(a).toMatchObject({ name: 'Nightly', model: '', target: null, precheck: { command: 'git fetch', timeout_secs: precheck.DEFAULT_TIMEOUT_SECS } })
    expect(book.create(morning({ precheck: { command: ' ', timeout_secs: 9 } }), 5000).precheck).toBeNull()
  })

  it('run only the newest slot, and only within its window', () => {
    const a = new Book().create(morning({ missed_run_grace_minutes: 45 }), at('2026-12-01T12:00Z'))
    const slot = at('2026-12-02T08:30Z')
    expect(Automation.due(a, at('2026-12-02T09:16Z'))).toEqual({ kind: 'run', slot })
    expect(Automation.due(a, at('2026-12-02T09:17Z'))).toEqual({ kind: 'missed', slot })
    // Closed for days: one run, never a backlog.
    expect(Automation.due(a, at('2026-12-06T08:31Z'))).toEqual({ kind: 'run', slot: at('2026-12-06T08:30Z') })
    Automation.advance(a, at('2026-12-06T08:31Z'))
    expect(a.next_run_at).toBe(at('2026-12-07T08:30Z'))
    expect(Automation.due({ ...a, enabled: false }, at('2026-12-07T08:30Z'))).toBeNull()
    a.schedule = 'nonsense'
    Automation.advance(a, at('2026-12-07T09:00Z'))
    expect(a.next_run_at).toBe(schedule.NEVER)
  })

  it('count from now when resumed or given another schedule', () => {
    const book = new Book()
    const { id } = book.create(morning({ enabled: false }), at('2026-12-01T12:00Z'))
    const later = at('2026-12-04T20:00Z')
    expect(book.setEnabled(id, true, later)).toMatchObject({ dtstart: later, next_run_at: at('2026-12-05T08:30Z') })
    const hourly = morning({ schedule: 'FREQ=HOURLY;BYMINUTE=15' })
    expect(book.edit(id, hourly, later).next_run_at).toBe(at('2026-12-04T20:15Z'))
    expect(book.edit(id, { ...hourly, prompt: 'other' }, later + 1200)).toMatchObject({ prompt: 'other', next_run_at: at('2026-12-04T20:15Z'), updated_at: later + 1200 })
    expect(() => book.edit('auto-none', hourly, later)).toThrow('no automation auto-none')
  })
})

describe('the history', () => {
  it('folds repeated skips and stays short', () => {
    const book = new Book()
    const a = book.create(morning(), 0)
    const one = book.skip(a, 100, 'unavailable', 'not open', 100)
    expect(book.skip(a, 200, 'unavailable', 'not open', 200)).toBe(one)
    expect([one.occurrences, Run.listedAt(one)]).toEqual([2, 200])
    expect(book.skip(a, 300, 'unavailable', 'open in another window', 300)).not.toBe(one)
    for (let i = 0; i < HISTORY_LIMIT + 12; i++) book.newRun(a, 1000 + i, 'manual', 1000 + i).status = 'finished'
    const waiting = book.newRun(a, 0, 'scheduled', 0)
    book.prune()
    const kept = book.runsOf(a.id)
    expect(kept).toHaveLength(HISTORY_LIMIT + 1)
    expect(kept).toContain(waiting)
    expect([kept[0]!.scheduled_for, book.latestRun(a.id)]).toEqual([1000 + HISTORY_LIMIT + 11, kept[0]])
    book.remove(a.id)
    expect(book.runs).toEqual([])
  })

  it('knows how runs end', () => {
    expect(RunStatus.all().filter(RunStatus.isFinal)).toEqual(['finished', 'gated', 'missed', 'unavailable', 'failed'])
    expect(RunStatus.all().filter(RunStatus.failed)).toEqual(['unavailable', 'failed'])
  })
})

describe('automations.json', () => {
  const EARLIER = {
    automations: [
      {
        id: 'auto-1', name: 'Review', prompt: 'Review open PRs', agent: 'codex', model: '', workspace: '/w', target: null, workspace_mode: 'new_per_run',
        schedule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', timezone: 'UTC', dtstart: 100, enabled: false, next_run_at: 5000, last_run_at: 4000, missed_run_grace_minutes: 30,
        precheck: { command: 'gh pr list', timeout_secs: 20 }, reuse_session: false, extra_args: '-m gpt-5', created_at: 100, updated_at: 200
      },
      { id: 'auto-2', name: 'Future agent', prompt: 'p', agent: 'agent-from-the-future', workspace: '/w', schedule: 'FREQ=HOURLY', enabled: true, next_run_at: 0 },
      { id: 'auto-3', name: 'Odd place', prompt: 'p', agent: 'claude_code', workspace: '/w', workspace_mode: 'on_the_moon', schedule: 'FREQ=HOURLY', enabled: true },
      { id: 'auto-4', name: 'Bare', prompt: 'p', workspace: '/w', schedule: 'FREQ=HOURLY' },
      { id: 'auto-5', name: 'Wrong type', prompt: 'p', workspace: '/w', schedule: 'FREQ=HOURLY', enabled: 'yes' }
    ],
    runs: [
      {
        id: 'arun-1', automation_id: 'auto-1', title: 'Review', scheduled_for: 4000, status: 'skipped_precheck', trigger: 'scheduled', created_at: 4000,
        precheck: { command: 'gh pr list', exit_code: 1, duration_ms: 30, stdout_truncated: true, completed_at: 4001 }, occurrences: 3, last_occurrence_at: 4600
      },
      { id: 'arun-2', automation_id: 'auto-2', scheduled_for: 10, status: 'dispatched', trigger: 'manual', created_at: 10 },
      { id: 'arun-3', automation_id: 'auto-1', status: 'exploded', created_at: 1 }
    ]
  }
  const save = (value: unknown): void => fs.writeFileSync(file(), typeof value === 'string' ? value : JSON.stringify(value))
  const saved = (): any => JSON.parse(fs.readFileSync(file(), 'utf8'))

  it('is written in its format', () => {
    const a = update((book) => book.create(morning({ precheck: { command: 'x', timeout_secs: 9 } }), at('2026-12-09T10:00Z')))
    update((book) => {
      const run = book.newRun(book.get(a.id)!, 2000, 'scheduled', 2000)
      Object.assign(run, { status: 'gated', precheck: { command: 'x', exit_code: 1, timed_out: false, duration_ms: 5, stdout: 'no', stderr: '', stdout_truncated: false, stderr_truncated: false, error: null, started_at: 1, completed_at: 2 } })
    })
    const next = at('2026-12-10T08:30Z')
    expect(saved()).toEqual({
      version: 2,
      automations: [
        {
          id: a.id, title: 'Morning triage', prompt: 'Look through new issues', agent: 'claude_code', workspace: '/srv/repo', run_in: 'folder',
          when: { rule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=30', zone: 'UTC', from: at('2026-12-09T10:00Z') }, enabled: true, due_at: next, catch_up_minutes: 240,
          gate: { command: 'x', timeout_secs: 9 }, continue_session: false, created_at: at('2026-12-09T10:00Z'), updated_at: at('2026-12-09T10:00Z')
        }
      ],
      runs: [
        {
          id: expect.stringMatching(/^arun-/), automation: a.id, title: 'Morning triage', slot: 2000, state: 'gated', by: 'schedule',
          gate: { command: 'x', exit_code: 1, timed_out: false, millis: 5, stdout: 'no', stdout_cut: false, stderr_cut: false, started_at: 1, ended_at: 2 }, created_at: 2000, repeats: 1
        }
      ]
    })
    expect(load().automations).toEqual([a])
    update((book) => book.remove(a.id))
    expect(saved()).toEqual({ version: 2, automations: [], runs: [] })
  })

  it('keeps the meaning of the earlier layout', () => {
    save(EARLIER)
    const book = load()
    expect(book.get('auto-1')).toMatchObject({
      name: 'Review', agent: 'codex', workspace_mode: 'new_per_run', dtstart: 100, next_run_at: 5000, last_run_at: 4000, enabled: false,
      missed_run_grace_minutes: 30, precheck: { command: 'gh pr list', timeout_secs: 20 }, extra_args: '-m gpt-5'
    })
    expect(book.get('auto-4')).toMatchObject({ agent: 'claude_code', enabled: true, missed_run_grace_minutes: DEFAULT_GRACE_MINUTES })
    expect(book.run('arun-1')).toMatchObject({ status: 'gated', trigger: 'scheduled', occurrences: 3, precheck: { exit_code: 1, duration_ms: 30, stdout_truncated: true, completed_at: 4001 } })
    expect(book.run('arun-3')).toBeNull()
  })

  it('keeps what it cannot read, and never runs it', () => {
    save(EARLIER)
    expect(load().automations.map((a) => a.id)).toEqual(['auto-1', 'auto-4'])
    const before = load()
    update((book) => void book.setEnabled('auto-4', false, 9))
    const { automations } = saved()
    expect(automations.slice(2)).toEqual([EARLIER.automations[1], EARLIER.automations[2], EARLIER.automations[4]])
    const again = load()
    expect(again.automations[0]).toEqual(before.automations[0])
    // The history of one that cannot be read stays with it.
    expect(again.runs).toEqual(before.runs)
    expect(again.run('arun-2')).not.toBeNull()
  })

  it('of an agent that was taken off the list stays, for the user to change or delete', () => {
    save({ version: 2, automations: [{ id: 'auto-9', title: 't', prompt: 'p', agent: 'own:gone', workspace: '/w', run_in: 'folder', when: { rule: 'x', from: 0 }, enabled: true, due_at: 0, catch_up_minutes: 5 }] })
    expect(load().automations).toMatchObject([{ id: 'auto-9', agent: 'own:gone' }])
  })

  it('without a required field is not taken as on', () => {
    save({ version: 2, automations: [{ id: 'auto-9', title: 't', prompt: 'p', agent: 'claude_code', workspace: '/w', run_in: 'folder', when: { rule: 'FREQ=HOURLY', from: 0 }, due_at: 0, catch_up_minutes: 5 }] })
    expect([load().automations.length, load().shelf.length]).toEqual([0, 1])
  })

  it('of a newer version is left alone', () => {
    const text = '{"version": 9, "automations": [{"id": "auto-x", "shape": "unknown"}], "runs": []}'
    save(text)
    expect(load().automations).toEqual([])
    expect(() => update((book) => book.automations.length)).toThrow('newer Cosmo (format 9)')
    expect(fs.readFileSync(file(), 'utf8')).toBe(text)
  })

  it('writes "never" as a number both apps read', () => {
    save({ version: 2, automations: [{ id: 'auto-9', title: 't', prompt: 'p', agent: 'claude_code', workspace: '/w', run_in: 'folder', when: { rule: 'x', from: 0 }, enabled: true, due_at: 0, catch_up_minutes: 5 }] })
    fs.writeFileSync(file(), fs.readFileSync(file(), 'utf8').replace('"due_at":0', '"due_at":9223372036854775807'))
    expect(load().automations[0]!.next_run_at).toBe(schedule.NEVER)
    update((book) => void (book.automations[0]!.prompt = 'q'))
    expect(fs.readFileSync(file(), 'utf8')).toContain('"due_at": 9007199254740991')
  })
})

describe('extra agent options', () => {
  it('split like a shell, expanding nothing', () => {
    expect(extraArgs.words(String.raw`a 'b c' "d \"e\" \\ \f" g'h'i`)).toEqual(['a', 'b c', String.raw`d "e" \ \f`, 'ghi'])
    expect(extraArgs.words(String.raw`'C:\dir\x' '' '$(x)'`)).toEqual([String.raw`C:\dir\x`, '', '$(x)'])
    for (const text of ["'open", '"open', String.raw`"open\"`, 'a; b', '$(x)', 'a|b']) expect(() => extraArgs.words(text), text).toThrow("can't be read")
  })

  it.each<[AgentKind, string, string[]]>([
    ['claude_code', "--model opus --effort=high --add-dir 'C:\\my docs' --add-dir src", ['--model', 'opus', '--effort', 'high', '--add-dir', 'C:\\my docs', '--add-dir', 'src']],
    ['claude_code', '   ', []],
    ['codex', '-m gpt-5 -c model_reasoning_effort=high', ['-m', 'gpt-5', '-c', 'model_reasoning_effort=high']],
    ['copilot', '--reasoning-effort xhigh --context long_context', ['--reasoning-effort', 'xhigh', '--context', 'long_context']],
    ['pi', '--thinking off', ['--thinking', 'off']],
    ['aider', '', []]
  ])('%s takes %s', (agent, text, args) => {
    expect(extraArgs.parse(agent, text)).toEqual(args)
  })

  it.each<[AgentKind, string, string]>([
    ['claude_code', '--dangerously-skip-permissions', "can't be set"],
    ['claude_code', '--resume abc', "can't be set"],
    ['claude_code', 'opus', 'not an option'],
    ['claude_code', '--model', 'needs a value'],
    ['claude_code', '--model --effort high', 'needs a value'],
    ['claude_code', '--model=', 'needs a value'],
    ['claude_code', '--model a --model b', 'twice'],
    ['claude_code', '--model x -- --resume', '--'],
    ['claude_code', '--model x | sh', 'shell'],
    ['claude_code', `--model ${'x'.repeat(2048)}`, 'KB'],
    ['claude_code', '--model a\nb', 'one line'],
    ['codex', '-c sandbox_mode=danger-full-access', 'may only set'],
    ['codex', '-c model_reasoning_effort=', 'may only set'],
    ['copilot', '--reasoning-effort extreme', 'one of'],
    ['aider', '--model x', 'takes no extra options']
  ])('%s refuses %s', (agent, text, why) => {
    expect(() => extraArgs.parse(agent, text)).toThrow(why)
  })

  it('have an example per agent', () => {
    expect((['aider', 'claude_code', 'codex'] as const).map(extraArgs.placeholder)).toEqual(['', '--model opus --effort high --add-dir docs', '-m model-id -c model_reasoning_effort=high'])
    expect([extraArgs.supported('aider'), extraArgs.supported('claude_code')]).toEqual([false, true])
  })
})

it('finds agents by any name', () => {
  expect(['claude', 'Claude_Code', 'CODEX', ' ', 'nobody'].map(agentNamed)).toEqual(['claude_code', 'claude_code', 'codex', null, null])
})

describe('a precheck', () => {
  const windows = process.platform === 'win32'

  it('passes only with exit code 0', async () => {
    const yes = await precheck.run(windows ? 'echo %PROBE%' : 'echo "$PROBE"', config, { PROBE: 'go ahead' }, 20)
    expect([PrecheckResult.passed(yes), yes.stdout.trim(), yes.stdout_truncated]).toEqual([true, 'go ahead', false])
    const no = await precheck.run('exit 4', config, {}, 20)
    expect([PrecheckResult.passed(no), PrecheckResult.failure(no)]).toEqual([false, 'The precheck exited with code 4.'])
    const gone = await precheck.run('echo x', path.join(config, 'none'), {}, 20)
    expect([PrecheckResult.passed(gone), gone.exit_code]).toEqual([false, null])
    expect(PrecheckResult.failure(gone)).toMatch(/^The precheck could not run: /)
  })

  it.skipIf(windows)('is stopped at its time limit, with what it started', async () => {
    const slow = await precheck.run('(sleep 30; touch late) & echo started; sleep 30', config, {}, 1)
    expect(slow).toMatchObject({ timed_out: true, exit_code: null, stdout: 'started\n' })
    expect(slow.duration_ms).toBeLessThan(10_000)
    expect(PrecheckResult.failure(slow)).toBe('The precheck ran out of time after 1s.')
    // What it leaves in the background holds nothing up.
    const quick = await precheck.run('sleep 30 & echo done', config, {}, 20)
    expect([PrecheckResult.passed(quick), quick.duration_ms < 10_000]).toEqual([true, true])
  })

  it.skipIf(windows)('keeps the end of what it prints, from a whole character', async () => {
    const long = await precheck.run(`node -e "process.stdout.write('é'.repeat(9000) + 'xend')"`, config, {}, 20)
    expect(long.stdout_truncated).toBe(true)
    expect(long.stdout).toMatch(/^é+xend$/)
    expect(Buffer.byteLength(long.stdout)).toBeLessThanOrEqual(8192)
    expect([precheck.clampTimeout(0), precheck.clampTimeout(99_999)]).toEqual([1, precheck.MAX_TIMEOUT_SECS])
  })
})
