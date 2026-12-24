import { expect, it } from 'vitest'
import { collect, type Entry, type Source } from '../../src/core/activity'
import { RunInfo } from '../../src/core/orchestrator/types'
import type { ChatItem } from '../../src/core/session'

/** A session that started at second `started` and whose items came a second after each other. */
function session(id: string, started: number, items: ChatItem[], ended: Partial<RunInfo> = {}): Source {
  const entries = items.map((item, i) => ({ seq: i, ts: (started + i + 1) * 1000, key: null, item }))
  return { info: { ...RunInfo.bare(id, 'working', false), started, ...ended }, chat: { entries: () => entries } }
}
const shown = (entries: Entry[]): string[] => entries.map((e) => `${e.run} ${e.kind} ${e.text}`.trim())

it('tells what every session did, newest first', () => {
  const a = session('a', 100, [
    { type: 'user_message', text: '\n  Fix the login \nplease' },
    { type: 'thinking', text: 'hm' },
    { type: 'tool_call', id: '1', name: 'Bash', input: 'npm test\n--all', output: null, status: 'ok' },
    { type: 'diff', file: 'src/a.ts', hunks: [] },
    { type: 'task', id: 'b', title: 'Write the tests', agent: 'codex' }
  ], { state: 'done', ended: 104 })
  const b = session('b', 101, [
    { type: 'message', from: 'Lead', text: 'Look here' },
    { type: 'message', from: 'you', text: 'Go on' },
    { type: 'permission_request', id: 'p', tool: 'Bash', detail: 'rm -rf dist', state: 'allowed' }
  ])
  const entries = collect([a, b])
  expect(shown(entries)).toEqual([
    'a done', 'a handed_over Write the tests', 'a edit src/a.ts', 'b permission Bash: rm -rf dist', 'a tool Bash npm test', 'b message Go on', 'b received Look here',
    'a message Fix the login', 'b started', 'a started'
  ])
  // The end is no earlier than the last thing said, though it is counted in whole seconds.
  expect(entries[0]!.ts).toBe(105_000)
  expect(entries[6]).toMatchObject({ from: 'Lead', state: null })
  expect(entries[3]).toMatchObject({ from: null, state: 'allowed' })
  expect(new Set(entries.map((e) => `${e.run} ${e.seq}`)).size).toBe(entries.length)
})

it('is bounded, and makes only the lines it returns', () => {
  const said = (n: number): ChatItem[] => Array.from({ length: n }, (_, i) => ({ type: 'agent_text', text: `line ${i} ${'x'.repeat(300)}` }))
  const many = Array.from({ length: 10 }, (_, n) => session(`s${n}`, n, said(1000)))
  const entries = collect(many)
  expect(entries).toHaveLength(2000)
  expect(entries[0]!.text).toMatch(/^line 999 x+…$/)
  expect([...entries[0]!.text]).toHaveLength(200)
  const one = collect([many[0]!])
  expect(one).toHaveLength(401)
  expect(one.at(-1)!.kind).toBe('started')
})
