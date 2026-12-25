import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import { setTrusted } from '../../src/core/config/workspace_trust'
import type { CommentGroup } from '../../src/core/gh'
import type { Standing } from '../../src/core/pull_follow'
import { Emitter } from '../../src/core/util/emitter'
import { Git } from '../../src/main/git'
import { PullFollows } from '../../src/main/git/pull_follow'
import type { Notices } from '../../src/main/notices'
import type { Sessions } from '../../src/main/sessions'
import type { Settings } from '../../src/main/settings'
import type { Workspaces } from '../../src/main/workspaces'
import { commit, git as run, repo, tempDir, write } from '../core/util/repo'

vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))
vi.hoisted(() => Object.assign(process.env, { COSMO_TEST: '1', COSMO_FOLLOW_MS: '40' }))

interface Fake { id: string; state: string; cwd: string; branch: string; parent: null; limited: boolean; resumable: boolean }
type Outcome = 'at_work' | 'rests' | { ok: boolean; text: string }

const calls = new Emitter<{ run: { root: string; id: string } }>()
const spaces = new Emitter<{ change: void }>()
let root = ''
let origin = ''
let hub: Standing
let runs: Fake[]
let prompts: string[]
let outcome: Outcome
let open: boolean
let told: { title: string; text?: string; kind?: string }[]
let follows: PullFollows
let git: Git
const key = () => ({ root, cwd: root, number: 7 })
const state = () => follows.of(key())
const pushed = (): string => run(origin, 'log', '-1', '--format=%s', 'gift')
const broken: Standing['broken'] = [['CI / test', '']]

const orchestrator = {
  runs: () => runs, chat: () => null, outcome: (id: string) => (runs.find((one) => one.id === id)?.state === 'working' ? 'at_work' : outcome),
  start: ({ prompt, cwd }: { prompt: string; cwd: string }) => {
    prompts.push(prompt)
    runs.unshift({ id: `r${prompts.length}`, state: 'working', cwd, branch: 'gift', parent: null, limited: false, resumable: true })
    return runs[0]!.id
  },
  sendFromChat: (id: string, prompt: string) => {
    prompts.push(prompt)
    runs.find((one) => one.id === id)!.state = 'working'
  }
}
/** The agent's turn ends; before that it wrote `files`. */
function ends(files: Record<string, string>, text = 'Done.\nCommit: Repair the total', ok = true): void {
  write(root, files)
  outcome = { ok, text }
  const one = runs.find(({ state }) => state === 'working')!
  one.state = 'idle'
  calls.emit('run', { root, id: one.id })
}
/** GitHub has the commit that was pushed now. */
const arrives = (more: Partial<Standing>): void => void Object.assign(hub, { head: run(origin, 'rev-parse', 'gift') }, more)
const asked = (n: number): Promise<void> => vi.waitFor(() => expect(prompts).toHaveLength(n), 5000)
const says = (word: string): Promise<void> => vi.waitFor(() => expect(state().word).toBe(word), 5000)

beforeEach(async () => {
  follows?.end(key())
  root = repo()
  origin = path.join(tempDir(), 'origin.git')
  run(root, 'clone', '-q', '--bare', root, origin)
  run(root, 'remote', 'add', 'origin', origin)
  run(root, 'checkout', '-q', '-b', 'gift')
  const head = commit(root, 'Add gift cards', { 'cart.js': 'let total = 0\n' })
  run(root, 'push', '-q', '-u', 'origin', 'gift')
  hub = { number: 7, title: 'Gift cards', url: 'https://github.com/o/r/pull/7', branch: 'gift', state: 'open', head, broken, running: false, passed: false, comments: [] }
  ;[runs, prompts, told, outcome, open] = [[], [], [], 'at_work', true]
  calls.removeAllListeners()
  spaces.removeAllListeners()
  const workspaces = { all: () => (open ? [{ root }] : []), get: () => ({ root }), on: spaces.on.bind(spaces) } as unknown as Workspaces
  const sessions = { on: calls.on.bind(calls), of: () => orchestrator, run: (_: string, id: string) => runs.find((one) => one.id === id) ?? null, inFront: true } as unknown as Sessions
  git = new Git(workspaces, sessions, { get: () => AppConfig.default() } as unknown as Settings)
  vi.spyOn(git.forges, 'open').mockResolvedValue({ pulls: { standing: async () => ({ ...hub }), logs: async () => 'Expected 12, got 0' } } as never)
  vi.spyOn(git.pulls, 'refresh').mockResolvedValue()
  follows = new PullFollows(git, { say: (notice: (typeof told)[number]) => void told.push(notice) } as unknown as Notices)
})

it('is off at first, and says at once why it cannot be turned on', async () => {
  expect(state()).toMatchObject({ on: false, word: null, tries: 0, most: 3 })
  hub.branch = 'elsewhere'
  await expect(follows.start(key())).rejects.toMatchObject({ kind: 'no_checkout' })
  hub.state = 'merged'
  await expect(follows.start(key())).rejects.toThrow('not open')
  setTrusted(root, false)
  await expect(follows.start(key())).rejects.toThrow('trust')
  expect(follows.all(root)).toEqual([])
})

it('has an agent repair what failed, commits and pushes that, and says when all checks passed', async () => {
  await follows.start(key())
  await asked(1)
  expect(prompts[0]).toContain('Expected 12, got 0')
  await says('working')
  expect(state()).toMatchObject({ on: true, tries: 1, run: 'r1' })
  ends({ 'cart.js': 'let total = 12\n' })
  await vi.waitFor(() => expect(pushed()).toBe('Repair the total'), 5000)
  // As long as GitHub still shows the old commit nobody is asked again.
  await new Promise((done) => setTimeout(done, 200))
  expect([state().word, prompts.length]).toEqual(['checks', 1])
  arrives({ running: true, broken: [] })
  expect(told).toEqual([])
  arrives({ running: false, passed: true })
  await says('quiet')
  expect(told).toMatchObject([{ title: 'PR #7: all checks passed' }])
  hub.state = 'merged'
  await vi.waitFor(() => expect(state()).toMatchObject({ on: false, word: null }), 5000)
  expect([prompts.length, told.length]).toEqual([1, 1])
})

it('goes to the same session again, stops after three tries, and begins anew when it is turned on again', async () => {
  await follows.start(key())
  for (const n of [1, 2, 3]) {
    await asked(n)
    await says('working')
    ends({ 'cart.js': `let total = ${n}\n` }, `Commit: Try ${n}`)
    await vi.waitFor(() => expect(pushed()).toBe(`Try ${n}`), 5000)
    arrives({})
  }
  await says('tries')
  expect(state()).toMatchObject({ on: false, tries: 3, run: 'r1' })
  expect(runs).toHaveLength(1)
  expect(told).toMatchObject([{ title: 'PR #7: auto-fix stopped', kind: 'failed' }])
  await new Promise((done) => setTimeout(done, 200))
  expect(prompts).toHaveLength(3)
  await follows.start(key())
  await asked(4)
  expect(state().tries).toBe(1)
})

it('addresses new comments, each of them once, and goes on when nothing had to change', async () => {
  const group = (id: number): CommentGroup => ({ kind: 'thread', thread_id: `T${id}`, resolved: false, replies: [], root: {
    id, author: 'grace', body: `Rename it ${id}`, path: 'cart.js', side: 'RIGHT', line: 1, start_line: null, url: `u${id}`, is_outdated: false, created_at: '2026-12-01T10:00:00Z', may_write: true, approves: false
  } })
  Object.assign(hub, { broken: [], passed: true, comments: [group(1)] })
  await follows.start(key())
  await asked(1)
  expect(prompts[0]).toContain('Rename it 1')
  await says('working')
  ends({}, 'It has that name for a reason.')
  await says('quiet')
  expect(told).toMatchObject([{ title: 'PR #7: the agent changed nothing' }])
  hub.comments = [group(1), group(2)]
  await asked(2)
  expect(prompts[1]).toContain('Rename it 2')
  expect(prompts[1]).not.toContain('Rename it 1')
  Object.assign(hub, { broken, passed: false })
  ends({}, 'Named as asked before.')
  await asked(3)
  await says('working')
  ends({}, 'The test itself is wrong.')
  await says('stuck')
  expect(state()).toMatchObject({ on: true, tries: 3 })
})

it('touches nothing where other work lies in the branch', async () => {
  write(root, { 'mine.txt': 'not done yet' })
  await follows.start(key())
  await says('wait_changes')
  commit(root, 'My own work')
  await says('wait_push')
  run(root, 'push', '-q')
  arrives({})
  runs = [{ id: 'mine', state: 'working', cwd: root, branch: 'gift', parent: null, limited: false, resumable: true }]
  await says('wait_agent')
  run(root, 'checkout', '-q', 'main')
  await says('wait_checkout')
  expect(prompts).toEqual([])
  run(root, 'checkout', '-q', 'gift')
  runs[0]!.state = 'idle'
  await asked(1)
  // The agent that is there gets it.
  expect(state().run).toBe('mine')
})

it('takes in what somebody else pushed before an agent begins', async () => {
  const other = path.join(tempDir(), 'other')
  run(root, 'clone', '-q', '-b', 'gift', origin, other)
  const head = commit(other, 'From elsewhere', { 'b.txt': 'b\n' })
  run(other, 'push', '-q')
  hub.head = head
  await follows.start(key())
  await asked(1)
  expect(run(root, 'rev-parse', 'HEAD')).toBe(head)
})

it('stops and keeps the files when the agent is interrupted, fails, or its work cannot be pushed', async () => {
  await follows.start(key())
  await asked(1)
  await says('working')
  ends({ 'cart.js': 'half done\n' }, 'The usage limit is reached.', false)
  await says('failed')
  expect(state()).toMatchObject({ on: false, detail: 'The usage limit is reached.' })
  expect([pushed(), fs.readFileSync(path.join(root, 'cart.js'), 'utf8')]).toEqual(['Add gift cards', 'half done\n'])

  run(root, 'checkout', '-q', '.')
  await follows.start(key())
  await asked(2)
  await says('working')
  fs.writeFileSync(path.join(origin, 'hooks/pre-receive'), '#!/bin/sh\necho protected >&2\nexit 1\n', { mode: 0o755 })
  ends({ 'cart.js': 'let total = 12\n' })
  await says('failed')
  expect(state().detail).toMatch(/protected|rejected|declined/)
  expect(told.map(({ kind }) => kind)).toEqual(['failed', 'failed'])
})

it('does not commit what an agent did after it was turned off or the project was closed, and goes on when that opens again', async () => {
  await follows.start(key())
  await asked(1)
  await says('working')
  open = false
  spaces.emit('change')
  ends({ 'cart.js': 'let total = 12\n' })
  await new Promise((done) => setTimeout(done, 200))
  expect(pushed()).toBe('Add gift cards')
  open = true
  spaces.emit('change')
  // What is left of it is the user's to look at.
  await says('wait_changes')
  expect(state().tries).toBe(1)
  follows.end(key())
  expect(state()).toMatchObject({ on: false, word: null })
  expect(prompts).toHaveLength(1)
})
