import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, git, repo, tempDir, write } from './util/repo'
import { readJson } from './util/sandbox'
import * as cleanup from '../../src/core/cleanup'
import { contentReasons, readMergedPrs } from '../../src/core/cleanup/evidence'
import { workspace_trust } from '../../src/core/config'
import { gitStarts } from '../../src/core/process'
import { Store } from '../../src/core/store'
import * as missions from '../../src/core/missions'
import * as meta from '../../src/core/worktree_meta'

const DAY = 86_400
const NOW = 1000 * DAY
const { Rules, ProjectPolicy, Settings } = cleanup

const git0: cleanup.GitState = { clean: true, dirty: 0, ahead_of_base: 3, landed: true, unpushed: null, ignored: [], merged_pr: null }
const merged = (more: Partial<cleanup.Candidate> = {}): cleanup.Candidate => ({
  root: '/w', path: '/w/x', name: 'x', branch: 'x', is_main: false, status: null, reasons: ['merged'], blockers: [], last_activity: NOW - 2 * DAY, git: git0, size: null, open_pr: null, ...more
})
const rules = (more: object = {}): cleanup.Rules => Rules.from({ merged: { enabled: true }, ...more })
const global = (of: cleanup.Rules): cleanup.Policy => cleanup.resolve(of, { use: 'global' })
const evaluate = (c: cleanup.Candidate, policy = global(rules())): cleanup.Evaluation => cleanup.evaluate(c, policy, NOW)
const keep = (cause: cleanup.KeepCause, reason: cleanup.Reason | null = null, waiting: cleanup.Waiting | null = null): cleanup.Evaluation => ({ action: 'keep', cause, reason, waiting })

describe('the decision', () => {
  it('removes nothing until a rule is on', () => {
    expect(evaluate(merged(), global(Rules.default()))).toEqual(keep('rules_off'))
    expect(evaluate(merged({ is_main: true }))).toEqual(keep('not_removable'))
    expect(evaluate(merged(), cleanup.resolve(rules(), { use: 'off' }))).toEqual(keep('project_off'))
    const custom = cleanup.resolve(Rules.default(), { use: 'custom', rules: rules() })
    expect([custom.source, evaluate(merged(), custom).action]).toEqual(['project_custom', 'delete'])
  })

  it('keeps a marked worktree that is in use or holds work', () => {
    expect(evaluate(merged())).toEqual({ action: 'delete', reason: 'merged' })
    const causes: [cleanup.Blocker[], cleanup.KeepCause][] = [
      [['live_agent'], 'agent_running'], [['running_terminal'], 'terminal_running'], [['mission'], 'of_mission'], [['open_pr'], 'open_pr'], [['dirty_files'], 'uncommitted_changes'],
      [['unpushed_commits'], 'unpushed_commits'], [['ignored_files'], 'ignored_files'], [['active_workspace'], 'active_workspace'], [['archive_script'], 'archive_script'],
      [['locked'], 'git_unknown'], [['unknown_base'], 'git_unknown'], [['git_status_error'], 'git_unknown'], [['dirty_files', 'live_agent'], 'agent_running']
    ]
    for (const [blockers, cause] of causes) expect(evaluate(merged({ blockers })), cause).toEqual(keep(cause, 'merged'))
    expect(evaluate(merged({ blockers: ['pinned'] }))).toEqual(keep('pinned'))
    expect(evaluate(merged({ blockers: ['ignored_files'] }), global(rules({ keep_when: 'uncommitted' }))).action).toBe('delete')
    expect(evaluate(merged({ last_activity: NOW - 60 }))).toEqual(keep('recently_active', 'merged'))
    // G5: no word from git is not "clean".
    expect(evaluate(merged({ git: { ...git0, clean: null } }))).toEqual(keep('git_unknown', 'merged'))
    expect(evaluate(merged({ git: { ...git0, clean: false } }))).toEqual(keep('uncommitted_changes', 'merged'))
  })

  it('waits for the days of a rule', () => {
    const p = global(Rules.from({ unchanged: { enabled: true, after_days: 5 }, inactive: { enabled: true, after_days: 30 } }))
    const unchanged = merged({ reasons: ['unchanged'] })
    expect(evaluate(unchanged, p)).toEqual(keep('waiting', null, { elapsed_days: 2, after_days: 5 }))
    expect(evaluate({ ...unchanged, last_activity: NOW - 6 * DAY }, p)).toEqual({ action: 'delete', reason: 'unchanged' })
    expect(evaluate(merged({ reasons: [], last_activity: NOW - 31 * DAY }), p)).toEqual({ action: 'delete', reason: 'inactive' })
    expect(evaluate(merged({ reasons: [], last_activity: NOW - 6 * DAY }), p)).toEqual(keep('waiting', null, { elapsed_days: 6, after_days: 30 }))
    expect(evaluate(merged({ reasons: [] }))).toEqual(keep('no_rule_matched'))
  })

  it('marks by what git says', () => {
    const reasons = (ahead_of_base: number | null, landed: boolean, merged_pr: number | null): cleanup.Reason[] => contentReasons({ ...git0, ahead_of_base, landed, merged_pr })
    expect([reasons(0, true, null), reasons(2, true, null), reasons(2, false, null), reasons(2, false, 9), reasons(null, false, 9)]).toEqual([['unchanged'], ['merged'], [], ['merged'], []])
    expect(cleanup.KeepCause.key('no_rule_matched')).toBe('cleanup.keep_no_rule')
    expect(cleanup.Reason.key('merged')).toBe('cleanup.reason_merged')
  })
})

describe('the files', () => {
  it('of earlier versions keep their meaning, and what cannot be read is off', () => {
    const policy = (json: string): cleanup.ProjectPolicy => ProjectPolicy.from(JSON.parse(json))
    expect(['{"use":"off"}', '{"mode":"off"}', '{"mode":"global"}'].map(policy)).toEqual([{ use: 'off' }, { use: 'off' }, { use: 'global' }])
    const earlier = policy('{"mode":"custom","rules":{"merged":{"enabled":false},"unchanged":{"enabled":true,"afterDays":40},"keepWhen":"uncommitted"}}')
    expect(earlier).toMatchObject({ use: 'custom', rules: { unchanged: { enabled: true, after_days: 40 }, inactive: { enabled: false, after_days: 30 }, keep_when: 'uncommitted' } })
    const odd = ['{"mode":"sometimes"}', '{}', '7', '{"use":"custom"}', '{"use":"custom","rules":7}', '{"use":"custom","rules":{"keep_when":"never"}}', '{"use":"custom","rules":{"inactive":{"enabled":true,"after_days":"90"}}}']
    for (const json of odd) expect(policy(json), json).toEqual({ use: 'off' })
    expect(Rules.from({ unchanged: { enabled: true, after_days: 0 }, inactive: { after_days: 1e9 } })).toMatchObject({ unchanged: { after_days: cleanup.MIN_DAYS }, inactive: { after_days: cleanup.MAX_DAYS } })
  })

  // F3
  it('of a newer version are read field by field', () => {
    const settings = Settings.from({ rules: { inactive: { enabled: true, afterDays: 90 }, keepWhen: 'never' }, runs: [{ id: 'x', trigger: 'run-now' }], last_scheduled: 5 })
    expect(settings).toMatchObject({ rules: { inactive: { enabled: true, after_days: 90 }, keep_when: 'any_local_files' }, runs: [], last_scheduled: 5 })
  })

  it('a damaged choice of a project stays off, however often it is read', () => {
    const store = new Store(tempDir())
    expect(cleanup.projectPolicy(store)).toEqual({ use: 'global' })
    write(store.root(), { 'worktrees/cleanup.json': '{"use":"o' })
    expect([1, 2, 3].map(() => cleanup.projectPolicy(store))).toEqual([{ use: 'off' }, { use: 'off' }, { use: 'off' }])
    cleanup.setProjectPolicy(store, { use: 'custom', rules: rules() })
    expect(cleanup.projectPolicy(store)).toEqual({ use: 'custom', rules: rules() })
  })

  it('are due and named for people', () => {
    const on: cleanup.Settings = { rules: rules(), runs: [], last_scheduled: 0 }
    expect([cleanup.scheduledDue(on, 36_000), cleanup.scheduledDue({ ...on, last_scheduled: 35_995 }, 36_000), cleanup.scheduledDue({ ...on, rules: Rules.default() }, 36_000)]).toEqual([true, false, false])
    expect([512, 1536, 3 * 1024 ** 2, 5 * 1024 ** 5].map(cleanup.humanSize)).toEqual(['512 B', '1.5 KB', '3.0 MB', '5120.0 TB'])
  })
})

describe('on a real repository', () => {
  function worktree(root: string, branch: string): string {
    const folder = path.join(tempDir(), branch)
    git(root, 'worktree', 'add', '-q', '-b', branch, folder)
    return folder
  }

  /** One worktree squashed into main, one with commits of its own, one with uncommitted changes. */
  function setUp(): { root: string; store: Store; squashed: string; unmerged: string; dirty: string } {
    const root = repo()
    const squashed = worktree(root, 'squashed')
    commit(squashed, 'm', { 'm.txt': 'm\n' })
    commit(root, 'squash m', { 'm.txt': 'm\n' })
    const [unmerged, dirty] = [worktree(root, 'unmerged'), worktree(root, 'dirty')]
    commit(unmerged, 'u', { 'u.txt': 'u\n' })
    write(dirty, { 'd.txt': 'd\n' })
    const store = new Store(root)
    store.ensure()
    return { root, store, squashed, unmerged, dirty }
  }

  const live = (more: Partial<cleanup.Live> = {}) => (): cleanup.Live => ({ ...cleanup.Live.default(), ...more })
  const later = (): number => meta.now() + 2 * 3600

  it('finds what can go, with one look per worktree', async () => {
    const { root, store, squashed, unmerged, dirty } = setUp()
    const found = await cleanup.scan(root, store, live()(), true)
    const at = (folder: string): cleanup.Candidate => found.find((c) => c.path === folder)!
    expect(found[0]?.is_main).toBe(true)
    expect(at(squashed)).toMatchObject({ reasons: ['merged'], blockers: [], git: { landed: true, ahead_of_base: 1, clean: true } })
    expect(at(squashed).size).toBeGreaterThan(0)
    expect(at(unmerged)).toMatchObject({ reasons: [], blockers: ['unpushed_commits'] })
    expect(at(dirty)).toMatchObject({ reasons: ['unchanged'], blockers: ['dirty_files'], git: { clean: false, dirty: 1 } })
    const starts = gitStarts()
    await cleanup.scan(root, store, live()(), false)
    // One `git status` each; what a commit is to another is known, but for the merge that has a conflict.
    expect(gitStarts() - starts).toBeLessThanOrEqual(5)
    const rows = cleanup.preview(found, global(rules()), later())
    expect(rows.map((row) => [row.candidate.path, row.evaluation.action])[0]).toEqual([squashed, 'delete'])
    expect(rows.filter((row) => row.evaluation.action === 'delete')).toHaveLength(1)
  })

  it('removes by the project\'s rules, after an hour of rest, and files a report', async () => {
    const { root, store, squashed, unmerged, dirty } = setUp()
    expect((await cleanup.run(root, store, live(), 'run_now', later())).removed).toBe(0)
    cleanup.setProjectPolicy(store, { use: 'custom', rules: rules() })
    const soon = await cleanup.run(root, store, live(), 'run_now', meta.now())
    expect(soon.rows.find((row) => row.path === squashed)).toMatchObject({ outcome: 'kept', keep_cause: 'recently_active' })
    meta.update(store, squashed, (m) => (m.name = 'Mine'))
    const report = await cleanup.run(root, store, live(), 'run_now', later())
    expect(report).toMatchObject({ removed: 1, failed: 0, trigger: 'run_now' })
    // git cannot see a squash as merged, so the branch stays.
    expect(report.rows[0]).toMatchObject({ path: squashed, name: 'Mine', outcome: 'removed', reason: 'merged', keep_cause: null, branch_kept: 'squashed' })
    expect(report.freed).toBeGreaterThan(0)
    expect([squashed, unmerged, dirty].map((folder) => fs.existsSync(folder))).toEqual([false, true, true])
    expect(meta.load(store).get(squashed).name).toBeNull()
    expect(Settings.load().runs[0]).toEqual(report)
    const onDisk = readJson(path.join(process.env.COSMO_CONFIG_DIR!, 'workspace-cleanup.json')).runs[0]
    expect(Object.keys(onDisk)).toEqual(['id', 'trigger', 'root', 'started', 'finished', 'removed', 'kept', 'failed', 'freed', 'rows'])
    for (let n = 0; n < 30; n++) await cleanup.run(root, store, live(), 'hourly', later())
    expect(Settings.load().runs).toHaveLength(25)
  })

  // G5
  it('looks again right before it removes', async () => {
    const { root, store, squashed } = setUp()
    cleanup.setProjectPolicy(store, { use: 'custom', rules: rules() })
    let asked = 0
    // An agent starts there after the first look.
    const agentStarts = (): cleanup.Live => live({ agents: asked++ ? [path.join(squashed, 'src')] : [] })()
    const kept = await cleanup.run(root, store, agentStarts, 'hourly', later())
    expect(kept.rows.find((row) => row.path === squashed)).toMatchObject({ outcome: 'kept', keep_cause: 'agent_running', kept_on_recheck: true })
    // The user writes a file, or turns the rules off.
    const userWrites = (): cleanup.Live => {
      write(squashed, { 'mine.txt': 'x' })
      return live()()
    }
    asked = 0
    const written = await cleanup.run(root, store, () => (asked++ ? userWrites() : live()()), 'hourly', later())
    expect(written.rows.find((row) => row.path === squashed)).toMatchObject({ outcome: 'kept', keep_cause: 'uncommitted_changes' })
    expect(fs.existsSync(path.join(squashed, 'mine.txt'))).toBe(true)
  })

  it('keeps a worktree with a terminal, also one that was opened a moment ago', async () => {
    const { root, store, squashed } = setUp()
    cleanup.setProjectPolicy(store, { use: 'custom', rules: rules() })
    const terminal = [{ id: 'term-1', n: 1, cwd: path.join(squashed, 'src') }]
    let asked = 0
    const opens = (): cleanup.Live => {
      if (asked++) store.writeJson('runs/terminals.json', terminal)
      return live()()
    }
    const row = async (of: () => cleanup.Live): Promise<cleanup.RunRow | undefined> => (await cleanup.run(root, store, of, 'hourly', later())).rows.find(({ path: at }) => at === squashed)
    expect(await row(opens)).toMatchObject({ outcome: 'kept', keep_cause: 'terminal_running', kept_on_recheck: true })
    expect(await row(live())).toMatchObject({ outcome: 'kept', keep_cause: 'terminal_running' })
    // A list nobody can read says nothing about terminals: nothing goes.
    fs.writeFileSync(store.path('runs/terminals.json'), '[{')
    await expect(cleanup.run(root, store, live(), 'hourly', later())).rejects.toThrow()
    expect(fs.existsSync(squashed)).toBe(true)
    store.writeJson('runs/terminals.json', [])
    expect(await row(live())).toMatchObject({ outcome: 'removed' })
  })

  it('keeps the worktrees of a mission: its own branch, those of its attempts, and its sessions', async () => {
    const { root, store, squashed } = setUp()
    cleanup.setProjectPolicy(store, { use: 'custom', rules: rules() })
    const row = async (more: Partial<cleanup.Live> = {}): Promise<cleanup.RunRow | undefined> => (await cleanup.run(root, store, live(more), 'hourly', later())).rows.find(({ path: at }) => at === squashed)
    const kept = { outcome: 'kept', keep_cause: 'of_mission' }
    const mission = missions.add(store, { ...missions.Mission.new_('Shop', 'A shop', 'main'), branch: 'squashed' })
    expect(await row()).toMatchObject(kept)
    missions.edit(store, mission.id, (m) => {
      m.branch = 'cosmo/shop'
      m.steps = [{ ...missions.Step.from({ id: 's-1', title: 'Cart', brief: '' }), attempts: [{ ...missions.Attempt.new_(1, m.seat), branch: 'squashed' }] }]
    })
    expect(await row()).toMatchObject(kept)
    missions.remove(store, mission.id)
    expect(await row({ missions: [squashed] })).toMatchObject(kept)
    expect(await row()).toMatchObject({ outcome: 'removed' })
  })

  it('keeps what git cannot read, ignored files, and pinned or shown worktrees', async () => {
    const { root, store, squashed, unmerged } = setUp()
    commit(root, 'ignore', { '.gitignore': '.env\n' })
    const at = async (folder: string, of = live()()): Promise<cleanup.Candidate> => (await cleanup.scan(root, store, of, false)).find((c) => c.path === folder)!
    git(squashed, 'merge', '-q', 'main')
    write(squashed, { '.env': 'KEY=1', '.cosmo/state.json': '{}' })
    meta.update(store, squashed, (m) => (m.pinned = true))
    const all = await at(squashed, live({ active: squashed, terminals: [path.join(squashed, 'x')], open_prs: new Map([['squashed', 4]]) })())
    expect(all.blockers.sort()).toEqual(['active_workspace', 'ignored_files', 'open_pr', 'pinned', 'running_terminal'])
    expect([all.git.ignored, all.open_pr]).toEqual([['.env'], 4])
    fs.writeFileSync(path.join(git(unmerged, 'rev-parse', '--git-dir'), 'index'), 'garbage')
    expect(await at(unmerged)).toMatchObject({ blockers: ['git_status_error'], git: { clean: null }, reasons: [] })
    // G1: not trusted, so nothing is known, and nothing goes.
    workspace_trust.setTrusted(root, false)
    const starts = gitStarts()
    expect((await cleanup.scan(root, store, live()(), false)).every((c) => c.blockers.includes('git_status_error'))).toBe(true)
    expect(gitStarts()).toBe(starts)
  })

  it('takes a merged pull request for this very commit as merged', async () => {
    const { root, store, unmerged } = setUp()
    const head = git(unmerged, 'rev-parse', 'HEAD')
    const at = async (merged_prs: cleanup.MergedPr[]): Promise<cleanup.Candidate> => (await cleanup.scan(root, store, live({ merged_prs })(), false)).find((c) => c.path === unmerged)!
    // The newest of two pull requests from the same branch; its remote branch is deleted.
    const both = readMergedPrs([{ number: 5, headRefName: 'unmerged', headRefOid: head }, { number: 4, headRefName: 'unmerged', headRefOid: 'abc' }])
    expect(await at(both)).toMatchObject({ reasons: ['merged'], blockers: [], git: { merged_pr: 5 } })
    expect(await at(readMergedPrs([{ number: 5, headRefName: 'unmerged' }]))).toMatchObject({ reasons: [], git: { merged_pr: null } })
    expect(await at([{ number: 5, branch: 'someone', head }])).toMatchObject({ reasons: [], blockers: ['unpushed_commits'] })
    expect(readMergedPrs('nope')).toEqual([])
  })
})
