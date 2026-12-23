import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Board, COLORS, ICONS, laneOf, StatusDef } from '../../src/core/workspace_status'
import { STATUSES } from '../../src/core/worktree_meta'
import { useTemp } from './util/temp'

const temp = useTemp()
const board = (statuses: Partial<StatusDef>[] = []): Board => Board.from({ statuses })
const lane = (id: string, label: string, color: string, icon: string): StatusDef => ({ id, label, color, icon })

it('starts with a lane for every status of a worktree', () => {
  const { statuses, column_width } = Board.load()
  expect(statuses.map((l) => l.id)).toEqual([...STATUSES])
  expect(statuses.every((l) => StatusDef.isDefaultLabel(l) && COLORS.includes(l.color as never) && ICONS.includes(l.icon as never))).toBe(true)
  expect(column_width).toBe(300)
  expect(StatusDef.isDefaultLabel({ ...statuses[0]!, label: 'Later' })).toBe(false)
})

it('puts a card without a known status in progress, or in the first lane', () => {
  const { statuses } = board()
  expect([null, 'in-review', 'gone'].map((status) => laneOf(status, statuses)!.id)).toEqual(['in-progress', 'in-review', 'in-progress'])
  expect(laneOf('gone', [lane('a', 'A', 'blue', 'flag')])!.id).toBe('a')
  expect(laneOf(null, [])).toBeNull()
})

it('repairs what is saved', () => {
  const { statuses, column_width } = Board.from({
    column_width: 9,
    statuses: [lane('', '  Waiting   on QA ', 'nope', 'nope'), lane('waiting-on-qa', 'Again', 'red', 'flag'), { id: 'completed' }, lane('Ops / Infra', 'x'.repeat(100), 'teal', 'dot')]
  })
  expect(statuses).toEqual([
    lane('waiting-on-qa', 'Waiting on QA', 'plain', 'dot'), lane('again', 'Again', 'red', 'flag'), lane('completed', 'Status 3', 'done', 'check'),
    lane('ops-infra', 'x'.repeat(40), 'teal', 'dot')
  ])
  expect(column_width).toBe(240)
})

describe('an edit', () => {
  it('adds lanes with a name and id of their own', () => {
    const b = board()
    expect([Board.add(b, 'New status'), Board.add(b, 'New status'), Board.add(b, 'Todo'), Board.add(b, ' !! ')]).toEqual(['new-status', 'new-status-2', 'todo-2', 'status'])
    expect(b.statuses.slice(4).map((l) => l.label)).toEqual(['New status', 'New status 2', 'Todo 2', '!!'])
  })

  it('moves, changes and removes a lane, but never the last one', () => {
    const b = board()
    Board.move(b, 'completed', 0)
    Board.move(b, 'todo', 99)
    expect(b.statuses.map((l) => l.id)).toEqual(['completed', 'in-progress', 'in-review', 'todo'])
    Board.edit(b, 'todo', { label: ' Blocked ', color: 'red', icon: 'ban' })
    Board.edit(b, 'todo', { label: '  ', color: 'pink', icon: '' })
    expect(b.statuses[3]).toEqual(lane('todo', 'Blocked', 'red', 'ban'))
    expect(['todo', 'todo', 'in-review', 'completed', 'in-progress'].map((id) => Board.remove(b, id))).toEqual([true, false, true, true, false])
  })

  it('is saved over what is on disk now', () => {
    Board.update((b) => void Board.add(b, 'QA'))
    const after = Board.update((b) => void (b.column_width = 9999))
    expect(after).toEqual(Board.load())
    expect(after.column_width).toBe(480)
    expect(JSON.parse(fs.readFileSync(temp.at('config', 'workspace-board.json'), 'utf8')).statuses).toHaveLength(5)
  })
})
