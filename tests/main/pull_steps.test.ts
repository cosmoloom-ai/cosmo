import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BranchState } from '../../src/core/source_control'
import { commitPlan } from '../../src/main/git/changes'
import { type Facts, nextStep } from '../../src/main/git/next_step'
import { type BranchPull, Pulls } from '../../src/main/git/pulls'
import type { ChangeRow, PullBrief } from '../../src/shared/review'

const { prForBranch } = vi.hoisted(() => ({ prForBranch: vi.fn() }))
vi.mock('../../src/core/gh', async (original) => ({ ...(await original<object>()), prForBranch }))

const state = (over: Partial<BranchState> = {}): BranchState => ({
  branch: 'gift', changes: 0, staged: 0, conflicts: 0, operation: null, force_lease: false, upstream: { name: 'origin/gift', ahead: 0, behind: 0 }, remote: 'origin', base: 'origin/main', ahead_of_base: 2, ...over
})
const brief = (over: Partial<PullBrief> = {}): PullBrief => ({ number: 7, title: 'Gift cards', url: '', state: 'open', draft: false, checks: { passed: 1, failed: 0, running: 0 }, review: '', conflicts: false, ...over })
const none: BranchPull = { known: 'none', pull: null }
const facts: Facts = { files: 0, worktree: true, moved: true }
const kind = (s: Partial<BranchState>, pull: BranchPull = none, f: Partial<Facts> = {}): string | undefined => nextStep(state(s), pull, { ...facts, ...f }).step?.kind

describe('the one step that leads on', () => {
  it('goes from the files to the pull request, its merge and the clean-up', () => {
    expect(kind({ changes: 3 }, none, { files: 3 })).toBe('commit')
    expect(kind({})).toBe('open_pr')
    expect(kind({}, { known: 'open', pull: brief() })).toBe('merge_pr')
    expect(kind({}, { known: 'merged', pull: brief({ state: 'merged' }) })).toBe('clean_up')
    expect(kind({}, { known: 'merged', pull: brief({ state: 'merged' }) }, { worktree: false })).toBeUndefined()
  })

  it('puts first what stands in the way', () => {
    expect(kind({ conflicts: 1, operation: 'merge' }, none, { files: 3 })).toBe('resolve')
    expect(kind({ operation: 'merge' }, none, { files: 3 })).toBe('continue')
    expect(kind({ upstream: { name: 'origin/gift', ahead: 1, behind: 2 } })).toBe('sync')
    expect(kind({ upstream: { name: 'origin/gift', ahead: 1, behind: 2 }, force_lease: true })).toBe('force_push')
    expect(kind({}, { known: 'open', pull: brief({ conflicts: true }) })).toBe('update')
    expect(kind({}, { known: 'open', pull: brief({ checks: { passed: 0, failed: 2, running: 1 } }) })).toBe('fix_checks')
    expect(nextStep(state(), { known: 'open', pull: brief({ checks: { passed: 0, failed: 0, running: 1 } }) }, facts).step?.waits).toBe('review.waits_checks')
  })

  it('merges here where there is no GitHub, and offers no clean-up of a branch that is only new', () => {
    expect(kind({ upstream: null, remote: null }, { known: 'unavailable', pull: null })).toBe('merge')
    expect(kind({ ahead_of_base: 0 }, none, { moved: false })).toBeUndefined()
    expect(kind({ branch: 'main', ahead_of_base: 1, upstream: { name: 'origin/main', ahead: 1, behind: 0 } })).toBe('push')
  })
})

describe('what a commit takes', () => {
  const row = (path: string, part: ChangeRow['part'], by: string[] = []): ChangeRow => ({ path, old_path: null, part, code: ' M', added: 1, removed: 0, by, viewed: false })

  it('is what is staged, else everything', () => {
    expect(commitPlan([row('a', 'changed'), row('b', 'changed')], null)).toEqual({ files: 2, only: null })
    expect(commitPlan([row('a', 'staged'), row('a', 'changed'), row('b', 'changed')], null)).toEqual({ files: 1, only: null })
    expect(commitPlan([row('done', 'committed')], null).files).toBe(0)
  })

  it('leaves out what other sessions in the folder wrote', () => {
    const rows = [row('mine', 'changed', ['me']), row('both', 'changed', ['me', 'you']), row('yours', 'changed', ['you'])]
    expect(commitPlan(rows, 'me')).toEqual({ files: 2, only: ['mine', 'both'] })
    expect(commitPlan([...rows, row('yours too', 'staged', ['you'])], 'me')).toEqual({ files: 2, only: ['mine', 'both'] })
    expect(commitPlan([row('mine', 'staged', ['me']), row('yours', 'changed', ['you'])], 'me')).toEqual({ files: 1, only: null })
  })
})

describe('the pull request of a branch on screen', () => {
  const detail = (running: boolean): object => ({
    number: 7, title: 'Gift cards', url: '', state: 'OPEN', is_draft: false, review_decision: '', mergeable: 'MERGEABLE',
    status_check_rollup: [{ __typename: 'CheckRun', name: 'test', status: running ? 'IN_PROGRESS' : 'COMPLETED', conclusion: running ? '' : 'SUCCESS', state: '' }]
  })
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    prForBranch.mockReset()
  })

  it('is asked for again while somebody looks, more often as long as checks run, and not after that', async () => {
    prForBranch.mockResolvedValueOnce(detail(true)).mockResolvedValue(detail(false))
    const [pulls, changed] = [new Pulls(() => true), vi.fn()]
    expect(pulls.of('/shop', '/shop', 'gift').known).toBe('loading')
    const stop = pulls.follow('/shop', changed)
    await vi.advanceTimersByTimeAsync(10)
    expect(pulls.of('/shop', '/shop', 'gift').pull?.checks.running).toBe(1)
    await vi.advanceTimersByTimeAsync(26_000)
    expect(prForBranch).toHaveBeenCalledTimes(2)
    expect(pulls.of('/shop', '/shop', 'gift').pull?.checks).toEqual({ passed: 1, failed: 0, running: 0 })
    await vi.advanceTimersByTimeAsync(40_000)
    expect(prForBranch).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(26_000)
    expect(prForBranch).toHaveBeenCalledTimes(3)
    expect(changed).toHaveBeenCalledTimes(3)
    stop()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(prForBranch).toHaveBeenCalledTimes(3)
  })

  it('is not asked for again while Cosmo is behind other windows', async () => {
    prForBranch.mockResolvedValue(detail(false))
    const pulls = new Pulls(() => false)
    pulls.of('/shop', '/shop', 'gift')
    const stop = pulls.follow('/shop', () => {})
    await vi.advanceTimersByTimeAsync(300_000)
    expect(prForBranch).toHaveBeenCalledTimes(1)
    stop()
  })

  it('stays known when the network is gone for a moment', async () => {
    prForBranch.mockResolvedValueOnce(detail(false)).mockRejectedValue(new Error('no network'))
    const pulls = new Pulls(() => true)
    pulls.of('/shop', '/shop', 'gift')
    await vi.advanceTimersByTimeAsync(10)
    await pulls.refresh('/shop', '/shop', 'gift')
    expect(pulls.of('/shop', '/shop', 'gift')).toMatchObject({ known: 'open', pull: { number: 7 } })
    await pulls.refresh('/shop', '/shop', 'other')
    expect(pulls.of('/shop', '/shop', 'other').known).toBe('unavailable')
  })

  it('says when checks failed, also when nobody looks any more; in the background it does not ask', async () => {
    const failed = { ...detail(false), status_check_rollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', state: '' }] }
    prForBranch.mockResolvedValueOnce(detail(true)).mockResolvedValue(failed)
    let isInFront = false
    const [pulls, told] = [new Pulls(() => isInFront), vi.fn()]
    pulls.on('failed', told)
    pulls.of('/shop', '/shop/tree', 'gift')
    await vi.advanceTimersByTimeAsync(180_000)
    expect(prForBranch).toHaveBeenCalledTimes(1)
    isInFront = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(told.mock.calls).toEqual([[{ root: '/shop', top: '/shop/tree', pull: expect.objectContaining({ number: 7, checks: { passed: 0, failed: 1, running: 0 } }) }]])
    // Told once, and asked no more: nothing runs.
    await vi.advanceTimersByTimeAsync(300_000)
    expect(prForBranch).toHaveBeenCalledTimes(2)
  })
})
