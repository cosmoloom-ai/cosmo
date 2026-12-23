import { describe, expect, it } from 'vitest'
import { agentByName } from '../../../src/core/orchestrator'
import { isAllow } from '../../../src/core/orchestrator/permissions'
import { validSessionId } from '../../../src/core/orchestrator/run'
import { turnActivity } from '../../../src/core/orchestrator/screen'
import { detectStall, exitMessage, statusLine } from '../../../src/core/orchestrator/screen_text'

describe('the working line', () => {
  it('skips what the agent draws around it', () => {
    const footer = 'accept edits on (shift+tab to cycle) · esc to interrupt'
    const thinking = '✻ Thinking… (12s · ↓ 300 tokens'
    const box = ['────────', '❯ ', '────────']
    const cases: [string[], string | null][] = [
      [['> say hi', '', `${thinking} · esc to interrupt)`, '', ...box, `  ⏵⏵ ${footer}`], `${thinking})`],
      [['✻ Pondering…', '────', '> ', '────', `  ▸▸ ${footer} · ← …`], '✻ Pondering…'],
      [['building', 'compiling foo', ''], 'compiling foo'],
      [['────', '❯ '], null],
      [['• Working (12s • esc to interrupt)', '', '› '], '• Working (12s)']
    ]
    for (const [lines, line] of cases) expect(statusLine(lines)).toBe(line)
  })
})

describe('a stall', () => {
  it('is one error over and over, or a long silence', () => {
    const minutes = 60_000
    const errors = Array.from({ length: 6 }, (_, i) => `error: build failed at line ${i}`)
    const steps = Array.from({ length: 6 }, (_, i) => `compiling crate ${i}`)
    expect(detectStall(errors, 0)).toBe('repeating_error')
    expect(detectStall(steps, 0)).toBeNull()
    expect(detectStall(steps, 9 * minutes)).toBeNull()
    expect(detectStall(steps, 60 * minutes)).toBe('silent')
  })
})

describe('what an agent does', () => {
  it('is told by its turn signals, but for a dialog', () => {
    // It said that its turn is over: a footer that reads like work changes nothing.
    expect(turnActivity(false, 'working', false)).toBe('idle')
    expect(turnActivity(false, 'blocked', false)).toBe('blocked')
    expect(turnActivity(true, 'blocked', false)).toBe('blocked')
    // Inside a turn it works through a quiet moment; stopped with Esc, it sends no end.
    expect(turnActivity(true, 'idle', false)).toBe('working')
    expect(turnActivity(true, 'idle', true)).toBe('idle')
    expect(turnActivity(null, 'working', false)).toBe('working')
  })
})

describe('the message of an agent that failed', () => {
  it('is the last thing it said, without its frame', () => {
    const screen = [
      '$ claude --session-id 1',
      '────────────────────',
      ' Quick safety check: Is this a project you created or one you trust?',
      ' ❯ No, exit',
      '   Yes, I trust this folder and its repository',
      '',
      ' Enter to confirm · Esc to cancel',
      '',
      "\x1b[31mClaude Code didn't start because this folder isn't trusted.\x1b[0m",
      'Run claude again and choose Yes, or run it in another folder.',
      '',
      ''
    ]
    expect(exitMessage(screen)).toBe(
      "Claude Code didn't start because this folder isn't trusted.\nRun claude again and choose Yes, or run it in another folder."
    )
    expect(exitMessage(['╭──╮', '│ > │', ''])).toBe('')
    expect(exitMessage(['$ claude --session-id 1', '> '])).toBe('')
    expect(exitMessage(['$ claude --session-id 1', 'Not signed in'])).toBe('Not signed in')
  })
})

describe('a reply to a permission request', () => {
  it('allows only with a word that means yes', () => {
    for (const yes of ['Approved. Go ahead.', 'allow', 'yes', 'OK', 'y']) expect(isAllow(yes), yes).toBe(true)
    for (const no of ['Denied. Do not do this.', 'yesterday it broke', 'okra', 'allowance: none', '', 'no']) expect(isAllow(no), no).toBe(false)
  })
})

describe('a session id', () => {
  it('has the shape agents give theirs', () => {
    for (const id of ['27000edd-8c7b-4ac5-a076-8c92e8d63fb7', 'rollout_2026.12.09-abc']) expect(validSessionId(id), id).toBe(true)
    for (const id of ['', 'x & calc', '%COMSPEC%', '--dangerously-skip-permissions', '..', 'a'.repeat(129)]) expect(validSessionId(id), id).toBe(false)
  })
})

describe('an agent', () => {
  it('is found by any of its names', () => {
    for (const name of ['claude', 'Claude Code', 'claude-code', 'CLAUDE_CODE']) expect(agentByName(name), name).toBe('claude_code')
    expect(agentByName('codex')).toBe('codex')
    expect(agentByName('nobody')).toBeNull()
  })
})
