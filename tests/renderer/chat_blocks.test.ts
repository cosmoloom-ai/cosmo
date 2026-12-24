import { describe, expect, it } from 'vitest'
import type { ChatEntry, ChatItem } from '../../src/core/session/types'
import { blocksOf, planOf, shownSteps, type Step } from '../../src/renderer/features/chat/blocks'

let seq = 0
const entry = (item: ChatItem): ChatEntry => ({ seq: seq++, ts: seq * 1000, key: null, item })
const user = (text: string) => entry({ type: 'user_message', text })
const said = (text: string) => entry({ type: 'agent_text', text })
const tool = (name: string, status: 'running' | 'ok' | 'error' = 'ok') => entry({ type: 'tool_call', id: `t${seq}`, name, input: 'x', output: null, status })
const diff = (file: string, added = 1, removed = 0) => entry({
  type: 'diff', file, hunks: [{ header: '', lines: [...Array<null>(added).fill(null).map(() => ({ kind: 'added' as const, text: '' })), ...Array<null>(removed).fill(null).map(() => ({ kind: 'removed' as const, text: '' }))] }]
})
const kinds = (entries: ChatEntry[], working = false): string[] => blocksOf(entries, working).map((b) => (b.kind === 'steps' ? `steps ${b.steps.length}` : b.kind))

describe('the blocks of a chat', () => {
  it('folds the work of a turn that is over into one line before its answer', () => {
    const entries = [user('Fix it'), said('Let me look.'), tool('Read'), tool('Bash', 'error'), said('Now the fix.'), tool('Edit'), diff('a.ts', 3, 1), said('Fixed.')]
    expect(kinds(entries)).toEqual(['user', 'steps 6', 'text', 'edited'])
    const [, steps, answer, edited] = blocksOf(entries, false)
    expect(steps).toMatchObject({ failed: 1, ms: 6000 })
    expect(answer).toMatchObject({ entry: { item: { text: 'Fixed.' } } })
    expect(edited).toMatchObject({ files: [{ file: 'a.ts', added: 3, removed: 1 }] })
  })

  it('keeps what the agent explained on the way', () => {
    expect(kinds([user('Fix it'), tool('Read'), said('Codes now apply:\n\n- one\n- two'), tool('Bash'), said('Tests pass.')])).toEqual(['user', 'steps 1', 'text', 'steps 1', 'text'])
  })

  it('shows what the agent says while it works', () => {
    expect(kinds([user('Fix it'), said('Let me look.'), tool('Read'), said('Now the fix.'), tool('Edit'), diff('a.ts')], true)).toEqual(['user', 'text', 'steps 1', 'text', 'steps 2'])
    // What it did before it spoke is over, however long the turn goes on.
    expect(blocksOf([user('Fix it'), tool('Read'), tool('Bash'), said('Now the fix.'), tool('Edit')], true).filter((b) => b.kind === 'steps').map((b) => b.ms)).toEqual([2000, null])
  })

  it('keeps what was asked and answered in the open, once', () => {
    const ask = (state: 'pending' | 'answered', reply: string | null) => entry({ type: 'ask', item: 'i1', approval: false, text: 'A or B?', options: [], command: null, state, reply })
    const answer = entry({ type: 'message', from: 'you', text: 'A' })
    expect(kinds([user('Go'), tool('Read'), ask('answered', 'A'), answer, said('A it is.')])).toEqual(['user', 'steps 1', 'ask', 'text'])
    // An open one stands above the message box.
    expect(kinds([user('Go'), tool('Read'), ask('pending', null)], true)).toEqual(['user', 'steps 1'])
    // The same words without a question are a message.
    expect(kinds([user('Go'), entry({ type: 'message', from: 'you', text: 'A' })])).toEqual(['user', 'message'])
  })

  it('shows work that was handed over as cards, those that came together as one list, and not the call that did it', () => {
    const task = (id: string) => entry({ type: 'task', id, title: id, agent: 'codex' })
    const handed = [user('Go'), tool('mcp__cosmo__delegate_task'), task('a'), tool('mcp__cosmo__delegate_task'), task('b')]
    expect(kinds(handed, true)).toEqual(['user', 'tasks'])
    expect(blocksOf(handed, true).at(-1)).toMatchObject({ tasks: [{ item: { id: 'a' } }, { item: { id: 'b' } }] })
    // What the agent did between two of them parts them; a call that failed is seen.
    expect(kinds([user('Go'), task('a'), tool('Read'), task('b'), tool('mcp__cosmo__delegate_task', 'error'), said('One could not start.')])).toEqual(['user', 'tasks', 'steps 1', 'tasks', 'steps 1', 'text'])
  })

  it('has a turn that began without the user, and one that only failed', () => {
    expect(kinds([entry({ type: 'status', text: 'Resumed' }), entry({ type: 'error', text: 'No network' })])).toEqual(['notes', 'error'])
  })

  it('says in the open what Cosmo noted after the work, and not what it noted on the way', () => {
    const note = (text: string) => entry({ type: 'status', text })
    expect(kinds([user('Go'), note('Resumed'), tool('Read'), note('Interrupted')])).toEqual(['user', 'steps 2', 'notes'])
  })

  it('keeps its keys while the chat grows', () => {
    const entries = [user('Go'), tool('Read'), said('One')]
    const before = blocksOf(entries, true).map((b) => b.key)
    entries.push(tool('Edit'), said('Two'))
    expect(blocksOf(entries, true).map((b) => b.key).slice(0, before.length)).toEqual(before)
  })

  it('counts a file changed twice once', () => {
    expect(blocksOf([user('Go'), diff('a.ts', 2, 1), diff('a.ts', 1, 1), diff('b.ts')], false).at(-1)).toMatchObject({ files: [{ file: 'a.ts', added: 3, removed: 2 }, { file: 'b.ts', added: 1, removed: 0 }] })
  })

  it('shows a change instead of the call that made it, unless that failed', () => {
    const steps = [tool('Edit'), diff('a.ts'), tool('Edit', 'error'), tool('Read')] as Step[]
    expect(shownSteps(steps).map(({ item }) => item.type)).toEqual(['diff', 'tool_call', 'tool_call'])
  })

  it('follows the last plan', () => {
    const plan = (text: string) => entry({ type: 'plan', steps: [{ text, status: 'pending' }] })
    expect(planOf([plan('old'), said('x'), plan('new')])).toEqual([{ text: 'new', status: 'pending' }])
    expect(planOf([said('x')])).toBeNull()
  })
})
