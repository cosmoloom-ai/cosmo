import { describe, expect, it } from 'vitest'
import { InboxItem } from '../../src/core/inbox'
import { RunInfo } from '../../src/core/orchestrator'
import { askOf, workList } from '../../src/main/work'

const run = (id: string, over: Partial<RunInfo> = {}): RunInfo => ({ ...RunInfo.bare(id, 'idle', false), cwd: '/p', started: 1, ...over })
const list = (runs: RunInfo[], items: InboxItem[] = [], there: string[] = []) =>
  workList({ root: '/p', runs, items, since: (r) => r.started }, (folder) => there.includes(folder))
const groups = (...args: Parameters<typeof list>) => Object.fromEntries(list(...args).map((w) => [w.id, w.group]))

describe('the list of work', () => {
  it('puts a session where the user has to look for it', () => {
    expect(groups([
      run('asks', { state: 'waiting' }), run('works', { state: 'working' }), run('queued', { state: 'queued' }), run('unseen', { unseen: true }),
      run('seen'), run('stopped', { state: 'stopped' }), run('failed', { state: 'failed' }), run('stuck', { state: 'working', stalled: 'quiet' as never })
    ])).toEqual({ asks: 'turn', works: 'working', queued: 'working', unseen: 'review', seen: 'earlier', stopped: 'earlier', failed: 'earlier', stuck: 'review' })
  })

  it('keeps one to review while its own folder is there', () => {
    const runs = [run('own', { cwd: '/wt/a' }), run('merged', { cwd: '/wt/b' }), run('inside', { cwd: '/p/sub' })]
    expect(groups(runs, [], ['/wt/a', '/p/sub'])).toEqual({ own: 'review', merged: 'earlier', inside: 'earlier' })
  })

  it('shows the sessions one started inside it, and is the user’s turn when one of them is', () => {
    const [lead, ...rest] = list([
      run('lead', { state: 'waiting_on_agent' }), run('maker', { state: 'working', parent: 'lead' }), run('tester', { state: 'waiting', parent: 'maker', started: 2 })
    ])
    expect(rest).toEqual([])
    expect(lead).toMatchObject({ id: 'lead', group: 'turn', status: 'working', helpers: [{ id: 'maker', group: 'turn', helpers: [{ id: 'tester', group: 'turn' }] }] })
  })

  it('leaves the worktree of a helper to the one that handed it work', () => {
    const [lead] = list([run('lead', { cwd: '/wt/lead' }), run('maker', { cwd: '/wt/maker', parent: 'lead' })], [], ['/wt/lead', '/wt/maker'])
    expect(lead).toMatchObject({ group: 'review', helpers: [{ id: 'maker', group: 'earlier' }] })
  })

  it('loses no session whose parent is gone', () => {
    expect(list([run('child', { parent: 'removed' })]).map((w) => w.id)).toEqual(['child'])
  })

  it('has the one that changed last first', () => {
    expect(list([run('a', { started: 1 }), run('b', { started: 3 }), run('c', { started: 2 })]).map((w) => w.id)).toEqual(['b', 'c', 'a'])
  })

  it('says what it asks, the oldest question first', () => {
    const ask = (id: string, created: number, over: Partial<InboxItem>): InboxItem => ({ ...InboxItem.new_('question', 'Agent', '', ''), id, created, run_id: 'a', ...over })
    const items = [ask('new', 2, { body: 'Which port?\n- 80\n- 8080' }), ask('old', 1, { kind: 'approval', permission: 'r1', title: 'Bash: npm test', body: 'npm test\nnpm run lint' })]
    const [work] = list([run('a', { state: 'waiting' })], items)
    expect(work!.now).toBe('Bash: npm test')
    expect(work!.asks).toEqual([
      { item: 'old', kind: 'permission', tool: 'Bash', text: 'npm test\nnpm run lint', command: null, options: [] },
      { item: 'new', kind: 'question', tool: null, text: 'Which port?', command: null, options: ['80', '8080'] }
    ])
  })

  it('has a failure to review until the user has looked at it, with its reason', () => {
    const item = { ...InboxItem.new_('error', 'Agent', 'x', 'The run failed.\n\n$ claude\n✕ not signed in'), run_id: 'a' }
    expect(list([run('a', { state: 'failed' })], [item])).toMatchObject([{ group: 'review', status: 'error', now: 'not signed in' }])
    // It printed nothing of its own: only what it was started with.
    expect(list([run('a', { state: 'failed' })], [{ ...item, body: 'The run failed.\n\n$ claude\n>' }])).toMatchObject([{ status: 'error', now: '' }])
    // It runs again: what went wrong before does not matter now.
    expect(list([run('a', { state: 'working', last_line: 'Reading' })], [item])).toMatchObject([{ group: 'working', now: 'Reading' }])
  })

  it('offers nothing to answer for a report', () => {
    expect(askOf(InboxItem.new_('report', 'Agent', 'Done', 'All of it'))).toBeNull()
  })
})
