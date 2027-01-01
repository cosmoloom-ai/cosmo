import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AgentLines, exportJson, fileKey } from '../../src/core/attribution'
import type { DiffLine } from '../../src/core/git'
import type { ChatEntry, DiffHunk } from '../../src/core/session/types'
import { within } from '../limits'

const ROOT = path.resolve('/w/repo')
const hunk = (...added: string[]): DiffHunk[] => [{ header: '@@', lines: added.map((text) => ({ kind: 'added', text })) }]
const line = (kind: DiffLine['kind'], n: number, text: string): DiffLine => ({ kind, old_no: null, new_no: n, text })
const added = (...texts: string[]): DiffLine[] => texts.map((text, i) => line('added', i + 1, text))

function written(file: string, agent: string, ...lines: string[]): AgentLines {
  const agents = new AgentLines()
  agents.addEdit(ROOT, agent, file, hunk(...lines))
  return agents
}

it('knows files by their path in the checkout', () => {
  expect(['src/a.rs', './src/b.rs', '../x.rs', '.', path.join(ROOT, 'src', 'c.rs'), `${ROOT}-2/a.rs`, ROOT].map((file) => fileKey(ROOT, file))).toEqual(['src/a.rs', 'src/b.rs', null, null, 'src/c.rs', null, null])
})

describe('the lines of a diff', () => {
  it('are the agent\'s where it wrote that text, and human again once edited', () => {
    const agents = written(path.join(ROOT, 'a.rs'), 'Claude Code', 'fn main() {', '    run();', '}')
    const diff = [line('context', 1, 'fn main() {'), ...added('fn main() {  ', '    run(); // tweaked by hand', '}', 'fn other() {}'), line('removed', 0, '    run();')]
    expect(agents.mark('a.rs', diff)).toEqual([null, 'Claude Code', null, null, null, null])
    expect(agents.mark('other.rs', diff)).toEqual(Array(6).fill(null))
  })

  it('that say nothing by themselves follow the lines beside them', () => {
    const agents = written('lib.rs', 'Codex', 'fn f() {', '', '    g();', '}')
    expect(agents.mark('lib.rs', [...added('fn f() {', '', '    g();', '}'), line('context', 5, '}'), line('added', 6, '}')])).toEqual(['Codex', 'Codex', 'Codex', 'Codex', null, null])
    // The nearest line before decides, before the one after.
    expect(agents.mark('lib.rs', added('mine();', '}', 'fn f() {'))).toEqual([null, 'Codex', 'Codex'])
  })

  it('take no time in a file of many brackets', () => {
    const agents = written('big.json', 'Codex', '{', '"a": 1')
    const start = performance.now()
    agents.mark('big.json', added(...Array(100_000).fill('{')))
    expect(performance.now() - start).toBeLessThan(within(2000))
  })
})

it('reads chats, and exports what it knows', () => {
  const entry = (seq: number, item: ChatEntry['item']): ChatEntry => ({ seq, ts: 0, key: null, item }) as ChatEntry
  const agents = new AgentLines()
  expect(agents.isEmpty()).toBe(true)
  agents.addChat(ROOT, 'Gemini', [entry(1, { type: 'user_message', text: 'go' } as ChatEntry['item']), entry(2, { type: 'diff', file: 'a.txt', hunks: hunk('hello world') } as ChatEntry['item'])])
  const json = JSON.parse(exportJson('main', [['a.txt', [line('added', 7, 'hello world'), line('added', 8, 'mine')]], ['b.txt', added('mine')]], agents))
  expect(json).toEqual({ kind: 'cosmo-ai-attribution', base: 'main', files: [{ path: 'a.txt', lines: [{ line: 7, agent: 'Gemini' }] }] })
})
