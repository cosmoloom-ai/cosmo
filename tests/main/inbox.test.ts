import { folder } from '../core/util/sandbox'
import { expect, it } from 'vitest'
import * as gates from '../../src/core/gates'
import * as inbox from '../../src/core/inbox'
import { InboxItem } from '../../src/core/inbox'
import { now } from '../../src/core/model'
import type { RunInfo } from '../../src/core/orchestrator'
import { APPROVE, DENY } from '../../src/core/session'
import { Store } from '../../src/core/store'
import { lettersOf } from '../../src/main/features/inbox'
import type { InboxShow } from '../../src/shared/inbox'

const item = (kind: InboxItem['kind'], title: string, body: string, more: Partial<InboxItem> = {}): InboxItem => ({ ...InboxItem.new_(kind, 'Lead · Codex', title, body), ...more })
const runOf = (id: string): RunInfo | null => (id === 'r-1' ? ({ title: 'Checkout', agent: 'codex', role: 'tester', crew_id: 'c-1' } as RunInfo) : null)

function filled(): (show: InboxShow, search?: string) => (string | boolean | null)[][] {
  const store = new Store(folder('inbox'))
  for (const one of [
    item('question', '', 'Which port?\n- 80\n- 8080', { created: now() - 100 + 10, run_id: 'r-1' }), item('report', 'Renamed the module', 'All 4 callers changed', { created: now() - 100 + 40, run_id: 'gone' }),
    item('approval', 'Codex wants to run a command', 'npm test', { created: now() - 100 + 20, permission: 'p-1', reply: APPROVE, state: 'answered' }), item('approval', 'rm -rf dist', 'rm -rf dist', { created: now() - 100 + 30, permission: 'p-2', reply: DENY, state: 'answered' }),
    item('error', 'Refunds', 'The run failed.\n\nnot signed in', { created: now() - 100 + 5, state: 'archived' })
  ]) inbox.push(store, one)
  gates.create(store, 'T-3', 'Which database?', ['Postgres', 'SQLite'], 'Architect', null)
  return (show, search = '') => lettersOf('/shop', store, { show, search }, runOf).map(({ kind, title, from, waits, verdict }) => [kind, title, from, waits, verdict])
}

it('shows what waits first, by whom, and what the answer was', () => {
  const letters = filled()
  expect(letters('open')).toEqual([['decision', 'Which database?', 'Architect · blocks task T-3', true, null], ['question', 'Which port?', 'tester · Checkout', true, null]])
  const all = letters('all')
  expect(all.slice(0, 2)).toEqual(letters('open'))
  expect(all.slice(2).map(([kind, , , waits, verdict]) => [kind, waits, verdict])).toEqual([['report', false, null], ['permission', false, false], ['permission', false, true]])
  // A session that is gone is named as it was.
  expect(all[2]).toEqual(['report', 'Renamed the module', 'Lead · Codex', false, null])
  expect(letters('archived').map(([kind, title]) => [kind, title])).toEqual([['error', 'Refunds']])
})

it('finds every word, in what was written, who wrote it and what was answered', () => {
  const letters = filled()
  const titles = (search: string, show: InboxShow = 'all') => letters(show, search).map(([, title]) => title)
  expect(titles('CALLERS renamed')).toEqual(['Renamed the module'])
  expect(titles('checkout port')).toEqual(['Which port?'])
  expect(titles('callers port')).toEqual([])
  expect(titles('signed', 'archived')).toEqual(['Refunds'])
})
