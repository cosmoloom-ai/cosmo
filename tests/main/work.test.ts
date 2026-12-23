import { describe, expect, it } from 'vitest'
import { InboxItem } from '../../src/core/inbox'
import { Attempt, Mission, Step } from '../../src/core/missions'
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

  describe('with missions', () => {
    const step = { ...Step.from({ id: 'cart', title: 'Cart' }), attempts: [{ ...Attempt.new_(1, Mission.new_('', '', '').seat), run: 'maker' }] }
    const mission = (over: Partial<Mission> = {}): Mission => ({ ...Mission.new_('Discount codes', '', 'main'), id: 'm', state: 'running', steps: [step], ...over })
    const brief = { state: 'running' as const, done: 0, total: 1, planning: false, asks: null }
    const part = { id: 'm', attempt: step.attempts[0]!.id, reviews: false }
    const withMission = (one: Mission, over: object, runs: RunInfo[]) =>
      workList({ root: '/p', runs, items: [], since: (r) => r.started, missions: [{ mission: one, brief: { ...brief, state: one.state, ...over } }] }, () => false)

    it('is one row with its agents in it, and what they started under them', () => {
      const rows = withMission(mission(), {}, [run('maker', { state: 'working', mission: part }), run('helper', { state: 'working', parent: 'maker' }), run('own')])
      expect(rows.map(({ id }) => id).sort()).toEqual(['m', 'own'])
      expect(rows.find(({ id }) => id === 'm')).toMatchObject({ group: 'working', status: 'working', helpers: [{ id: 'maker', helpers: [{ id: 'helper' }] }] })
    })

    it('waits for the user when it asks, or when one of its agents does', () => {
      expect(withMission(mission(), { asks: { kind: 'choose', step: 'Cart' } }, [])).toMatchObject([{ group: 'turn', status: 'waiting' }])
      expect(withMission(mission(), {}, [run('maker', { state: 'waiting', mission: part })])).toMatchObject([{ group: 'turn', status: 'waiting' }])
    })

    it('is to review until its work was brought home', () => {
      expect(withMission(mission({ state: 'done' }), {}, [])).toMatchObject([{ group: 'review' }])
      expect(withMission(mission({ state: 'done', delivered: 5 }), {}, [])).toMatchObject([{ group: 'earlier' }])
    })

    it('leaves out agents whose part is over, and loses none whose mission is gone', () => {
      const over = mission({ steps: [{ ...step, attempts: [{ ...step.attempts[0]!, closed: true }] }] })
      expect(withMission(over, {}, [run('maker', { state: 'stopped', mission: part })])).toMatchObject([{ id: 'm', helpers: [] }])
      expect(list([run('maker', { state: 'stopped', mission: part })]).map(({ id }) => id)).toEqual(['maker'])
    })
  })
})
