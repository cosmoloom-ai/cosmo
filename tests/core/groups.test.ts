import { expect, it } from 'vitest'
import { isGroup, matches, type Member } from '../../src/core/groups'

const member = (id: string, more: Partial<Member>): Member => ({
  id, agent_id: 'claude_code', agent_label: 'Claude Code', live: true, idle: false, cwd: '/w/shop', branch: null, crew: 'c1', ...more
})
const lead = member('r1', {})
const coder = member('r2', { agent_id: 'qwen_code', agent_label: 'Qwen Code', idle: true, cwd: '/w/shop-wt/Feat-Login', branch: 'feat/login' })
const reached = (to: string, sender: string | null = null, crew: string | null = 'c1'): string[] => [lead, coder].filter((m) => matches(to, m, sender, crew)).map((m) => m.id)

it('reaches the live sessions of the crew, never the sender', () => {
  expect(reached('@all')).toEqual(['r1', 'r2'])
  expect(reached('@all', 'r1')).toEqual(['r2'])
  expect(reached('@all', null, 'other')).toEqual([])
  expect(reached('@all', null, null)).toEqual(['r1', 'r2'])
  expect(matches('@all', { ...coder, live: false }, null, 'c1')).toBe(false)
})

it('picks by state, agent and place', () => {
  expect(reached('@idle')).toEqual(['r2'])
  expect(reached('@claude')).toEqual(['r1'])
  expect(reached('@Claude-Code')).toEqual(['r1'])
  expect(reached('@qwen')).toEqual(['r2'])
  for (const place of ['feat/login', 'FEAT-login', '/w/shop-wt/feat-login/', '\\w\\shop-wt\\feat-login']) expect(reached(`@worktree:${place}`)).toEqual(['r2'])
  expect(reached('@worktree:')).toEqual([])
  expect(reached('@codex')).toEqual([])
})

it('starts with @', () => {
  expect(['@all', '@', 'lead', ''].map(isGroup)).toEqual([true, false, false, false])
})
