import { folder, home, write } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { git } from '../util/repo'
import { addAgent, addEnded, open, sessionsOf } from './bench'
import type { Orchestrator } from '../../../src/core/orchestrator'
import { FILE } from '../../../src/core/orchestrator/session_db'
import type { Counted } from '../../../src/core/session/stats'
import type { TurnUsage } from '../../../src/core/session/types'
import { repoDir, defaultBase } from '../../../src/core/worktrees'

const DAY = 86_400_000
const ago = (days: number): Date => new Date(Date.now() - days * DAY)
const tokens = (input: number, output = 0, cache_read = 0, cache_write = 0) => ({ input, output, cache_read, cache_write })

/** A conversation as Claude Code keeps it, with a request for each of `asks`. */
function claude(cwd: string, id: string, asks: readonly { id: string; input: number; days?: number; model?: string }[]): string {
  const prompt = { type: 'user', cwd, sessionId: id, timestamp: ago(0).toISOString(), message: { role: 'user', content: 'Go on' } }
  const lines = asks.map(({ id: request, input, days = 0, model = 'claude-sonnet-5' }) => ({
    type: 'assistant', cwd, sessionId: id, timestamp: ago(days).toISOString(), requestId: request, message: { id: request, model, content: [], usage: { input_tokens: input, output_tokens: 0 } }
  }))
  return write(path.join(home, '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`), [prompt, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''))
}

function codex(cwd: string, id: string, input: number): void {
  const at = ago(0)
  const [year, month, day] = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0'))
  const used = { input_tokens: input + 500, cached_input_tokens: 500, output_tokens: 10, total_tokens: input + 510 }
  write(path.join(home, '.codex/sessions', year!, month!, day!, `rollout-${id}.jsonl`), [
    { type: 'session_meta', payload: { id, cwd } }, { type: 'turn_context', payload: { model: 'gpt-6-sol' } }, { type: 'event_msg', payload: { type: 'user_message', message: 'Go on' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: used, last_token_usage: used } } }
  ].map((line) => `${JSON.stringify({ timestamp: at.toISOString(), ...line })}\n`).join(''))
}

/** Agent and model with all their tokens and what they cost. */
const used = async (o: Orchestrator, days: number | null = null) =>
  (await o.usage(days)).models.map(({ agent, model, tokens: t, cost }) => [agent, model, t.input + t.output + t.cache_read + t.cache_write, cost === null ? null : Math.round(cost * 1e6) / 1e6])

const turn = (name: string, more: Partial<TurnUsage> = {}): { kind: 'turn_used' } & TurnUsage => ({ kind: 'turn_used', turn: name, model: 'gemini-4-neon-high', tokens: tokens(1000, 100, 2000), cost: null, ...more })

it('counts what ran in the project and its worktrees, also in those that are gone, and nothing of other projects', async () => {
  const root = folder('shop')
  git(root, 'init', '-q')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'first')
  const beside = path.join(folder('elsewhere'), 'shop-fix')
  git(root, 'worktree', 'add', '-q', beside)
  claude(root, 'in-it', [{ id: 'a', input: 1 }])
  claude(path.join(root, 'web'), 'below-it', [{ id: 'b', input: 10 }])
  claude(beside, 'in-a-worktree', [{ id: 'c', input: 100 }])
  claude(path.join(repoDir(defaultBase(), root), 'gone'), 'in-one-that-is-gone', [{ id: 'd', input: 1000 }])
  claude(`${root}-two`, 'beside-it', [{ id: 'e', input: 50_000 }])
  codex(root, 'thread', 700)
  codex(folder('other'), 'other', 90_000)
  const o = await open(root)
  // A session of the project that ran somewhere else.
  const run = addEnded(o)
  run.info.session = 'far-away'
  sessionsOf(o).touch(run)
  sessionsOf(o).records.flush()
  claude(folder('far'), 'far-away', [{ id: 'f', input: 10_000 }])
  expect(await used(o)).toEqual([['claude', 'claude-sonnet-5', 11_111, 0.022222], ['codex', 'gpt-6-sol', 1210, 0.0016]])
})

it('counts a request once that a fork repeats, and keeps what a deleted record said', async () => {
  const o = await open()
  const { root } = o.workspace
  const old = claude(root, 'old', [{ id: 'one', input: 5, days: 40 }, { id: 'two', input: 7, days: 3 }])
  expect(await used(o)).toEqual([['claude', 'claude-sonnet-5', 12, 0.000024]])
  expect(await used(o, 30)).toEqual([['claude', 'claude-sonnet-5', 7, 0.000014]])
  const fork = claude(root, 'fork', [{ id: 'one', input: 5, days: 40 }, { id: 'two', input: 7, days: 3 }, { id: 'three', input: 100 }])
  fs.utimesSync(old, ago(2), ago(2))
  expect(await used(o)).toEqual([['claude', 'claude-sonnet-5', 112, 0.000224]])
  // Claude Code deletes them after a month.
  fs.rmSync(old)
  fs.rmSync(fork)
  expect(await used(o)).toEqual([['claude', 'claude-sonnet-5', 112, 0.000224]])
  expect((await o.usage(4)).days.map(({ agent, tokens: t }) => [agent, t.input])).toEqual([['claude', 7], ['claude', 100]])
})

it('writes nothing when the records say what they said', async () => {
  const o = await open()
  claude(o.workspace.root, 'same', [{ id: 'q', input: 3, model: 'claude-opus-5' }, { id: 'r', input: 4 }, { id: 's', input: 5, days: 2 }])
  await o.usage(null)
  const size = (): number => fs.statSync(path.join(o.workspace.store.runsDir(), `${FILE}-wal`)).size
  const before = size()
  await o.usage(null)
  expect(size()).toBe(before)
})

it('adds up the turns of agents without records, each once, also when the session is removed', async () => {
  const o = await open()
  const agy = addAgent(o, { agent: 'antigravity' })
  agy.says({ kind: 'session_id', value: 'neon' }, turn('t:1'), turn('t:2', { tokens: tokens(500) }))
  // The app was restarted, and hears the end of the turn again.
  agy.says(turn('t:2', { tokens: tokens(500) }))
  // What it costs is what the vendor's list says, also for a model of another vendor and one with its vendor before it.
  agy.says(turn('t:3', { model: 'claude-sonnet-5-5-high', tokens: tokens(1_000_000) }))
  addAgent(o, { agent: 'kimi' }).says(turn('k:1', { model: 'openai/gpt-6-sol', tokens: tokens(0, 100_000) }))
  addAgent(o, { agent: 'kilocode' }).says(turn('x:1', { model: 'nobody-knows' }))
  const all: [Counted, string, number, number | null][] = [
    ['antigravity', 'claude-sonnet-5-5-high', 1_000_000, 2], ['kimi', 'openai/gpt-6-sol', 100_000, 1], ['antigravity', 'gemini-4-neon-high', 3600, 0.0063], ['kilocode', 'nobody-knows', 3100, null]
  ]
  expect(await used(o)).toEqual(all)
  o.remove(agy.id)
  expect(await used(o)).toEqual(all)
})

it('takes what an agent says a conversation cost apart into its turns', async () => {
  const o = await open()
  const { says } = addAgent(o, { agent: 'opencode' })
  const paid = (name: string, usd: number, of: 'turn' | 'conversation'): void => says(turn(name, { model: 'opencode/free', cost: { usd, of } }))
  says({ kind: 'session_id', value: 'ses_1' })
  paid('t:1', 0.25, 'conversation')
  paid('t:2', 0.75, 'conversation')
  paid('t:2', 0.75, 'conversation')
  // Another process of it goes on with the conversation.
  paid('u:1', 1, 'conversation')
  expect(await used(o)).toEqual([['opencode', 'opencode/free', 9300, 1]])
  paid('u:2', 0.5, 'turn')
  expect(await used(o)).toEqual([['opencode', 'opencode/free', 12_400, 1.5]])
})

it('gets its table in a database of an earlier Cosmo', async () => {
  const o = await open()
  const { id } = addEnded(o)
  sessionsOf(o).touch(sessionsOf(o).need(id))
  await o.shutdown()
  const db = new DatabaseSync(path.join(o.workspace.store.runsDir(), FILE))
  db.exec('DROP TABLE usage; PRAGMA user_version = 1')
  db.close()
  claude(o.workspace.root, 'later', [{ id: 'z', input: 6 }])
  const next = await open(o.workspace.root)
  expect(next.runs().map((run) => run.id)).toEqual([id])
  expect(await used(next)).toEqual([['claude', 'claude-sonnet-5', 6, 0.000012]])
})
