import { expect, it } from 'vitest'
import { speaker, type Work, type WorkGroup, type WorkStatus } from '../../src/shared/work'

const one = (id: string, status: WorkStatus, group: WorkGroup, helpers: Work[] = []): Work =>
  ({ root: '/shop', id, title: id, agent: 'claude_code', role: null, status, group, now: '', asks: [], branch: null, cwd: '', since: 0, live: true, helpers })

it('speaks for the task itself, whatever those that work for it do', () => {
  expect(speaker(one('lead', 'done', 'earlier', [one('helper', 'done', 'earlier')])).id).toBe('lead')
  expect(speaker(one('lead', 'working', 'working', [one('helper', 'working', 'working')])).id).toBe('lead')
  expect(speaker(one('lead', 'done', 'review', [one('helper', 'unseen', 'review')])).id).toBe('lead')
})

it('speaks for the one that needs the user', () => {
  const asks = one('asks', 'waiting', 'turn')
  const failed = one('failed', 'error', 'review')
  expect(speaker(one('lead', 'working', 'turn', [failed, asks])).id).toBe('asks')
  expect(speaker(one('lead', 'done', 'review', [failed])).id).toBe('failed')
  expect(speaker(one('lead', 'waiting', 'turn', [asks])).id).toBe('lead')
  // A failure that was looked at calls nobody any more.
  expect(speaker(one('lead', 'done', 'earlier', [one('old', 'error', 'earlier')])).id).toBe('lead')
})
