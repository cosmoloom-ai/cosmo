import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, write } from './util/session'
import { carriedMessage, carryText, claudePromptParent, copyClaudeThrough, parseCommand, recordUuid, rekey } from '../../src/core/session/fork'
import { within } from '../limits'

const LINES = [
  '{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"s0","message":{"role":"user","content":"first"}}',
  '{"type":"assistant","uuid":"a1","parentUuid":"u1","sessionId":"s0","message":{"content":[{"type":"text","text":"one"}]}}',
  '{"type":"user","uuid":"m1","parentUuid":"a1","isMeta":true,"sessionId":"s0","message":{"content":"<local-command-caveat>Caveat</local-command-caveat>"}}',
  '{"type":"user","uuid":"u2","parentUuid":"m1","sessionId":"s0","message":{"role":"user","content":"second"}}',
  '{"type":"assistant","uuid":"x1","parentUuid":"u2","isSidechain":true,"sessionId":"s0","message":{"content":[{"type":"text","text":"sub"}]}}',
  '{"type":"assistant","uuid":"a2","parentUuid":"u2","sessionId":"s0","sourceToolAssistantUUID":"a1","message":{"content":[{"type":"text","text":"two"}]}}',
  '{"type":"summary","summary":"x","leafUuid":"a2"}'
]
const transcript = (lines = LINES): string => write(path.join(folder('fork'), 's0.jsonl'), lines)
const read = (file: string): Record<string, unknown>[] => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

describe('fork', () => {
  it('knows the record an entry came from', () => {
    expect(['c:abc-1:0:t', 'tool:t1', 'c::0:t'].map(recordUuid)).toEqual(['abc-1', null, null])
  })

  it('a rewind cuts before the prompt', async () => {
    const file = transcript()
    // The first prompt: there is nothing before it.
    expect(await claudePromptParent(file, 'u1')).toEqual({ parent: null })
    // The note before a local command goes too.
    expect(await claudePromptParent(file, 'u2')).toEqual({ parent: 'a1' })
    expect(await claudePromptParent(file, 'zz')).toBeNull()
  })

  it('copies the conversation up to a message, with new ids', async () => {
    const file = transcript()
    const { path: copy, renamed } = await copyClaudeThrough(file, 'a1', 's1')
    expect(copy).toBe(path.join(path.dirname(file), 's1.jsonl'))
    expect([...renamed.keys()].sort()).toEqual(['a1', 'u1'])
    expect(rekey('c:a1:0:t', renamed)).toBe(`c:${renamed.get('a1')}:0:t`)
    expect(rekey('c:a2:0:t', renamed)).toBeNull()
    const out = read(copy)
    expect(out).toMatchObject([
      { sessionId: 's1', uuid: renamed.get('u1'), parentUuid: null, message: { content: 'first' } },
      { sessionId: 's1', uuid: renamed.get('a1'), parentUuid: renamed.get('u1') }
    ])
    expect(renamed.get('u1')).not.toBe('u1')
    // To the end: subagents and the summary stay out, links inside follow the new ids.
    const all = read((await copyClaudeThrough(file, 'a2', 's2')).path)
    expect(all).toHaveLength(5)
    expect(all.some((v) => v.isSidechain || v.type === 'summary')).toBe(false)
    expect(all[4]!.sourceToolAssistantUUID).toBe(all[1]!.uuid)
    await expect(copyClaudeThrough(file, 'nope', 's3')).rejects.toThrow('not in the conversation')
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual(['s0.jsonl', 's1.jsonl', 's2.jsonl'])
  })

  it('takes a long conversation in one go', async () => {
    const count = 100_000
    const file = transcript(Array.from({ length: count }, (_, i) =>
      JSON.stringify({ type: i % 2 ? 'assistant' : 'user', uuid: `r${i}`, parentUuid: i > 0 ? `r${i - 1}` : null, message: { content: 'x'.repeat(100) } })))
    const began = performance.now()
    const { path: copy, renamed } = await copyClaudeThrough(file, `r${count - 1}`, 's1')
    // Looking each link up in all the others would take minutes.
    expect(performance.now() - began).toBeLessThan(within(8000))
    expect(renamed.size).toBe(count)
    const out = read(copy)
    expect(out).toHaveLength(count)
    expect(out.slice(1).every((v, i) => v.parentUuid === out[i]!.uuid)).toBe(true)
  })

  it('knows the commands of the chat', () => {
    expect(parseCommand('/fork')).toEqual({ kind: 'fork' })
    expect([' /exit ', '/quit'].map(parseCommand)).toEqual([{ kind: 'exit' }, { kind: 'exit' }])
    expect(parseCommand('/btw what is x?')).toEqual({ kind: 'side', value: 'what is x?' })
    expect(parseCommand('/side  why\nso')).toEqual({ kind: 'side', value: 'why\nso' })
    // Only the bare command, and a question where one is needed.
    expect(['/exit now', '/btw', '/btw  ', '/forkx', 'fork', '/fork it'].map(parseCommand)).toEqual([null, null, null, null, null, null])
    expect(['/btwx', 'a /btw b'].map(parseCommand)).toEqual([null, null])
  })

  it('carries a conversation over in a file', () => {
    const turns = [{ user: true, text: 'fix the bug' }, { user: false, text: 'fixed' }]
    const all = carryText('Bug', turns, 10_000)
    expect(all).toContain('[User]\nfix the bug')
    expect(all).toContain('[Agent]\nfixed')
    // The newest turns are kept.
    const short = carryText('Bug', turns, 95)
    expect(short).not.toContain('fix the bug')
    expect(short).toContain('fixed')
    expect(carriedMessage('c.md', ' go ')).toMatch(/c\.md\n\ngo$/)
  })
})
