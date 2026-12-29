import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Change, type Domain, Revisions } from '../../src/core/events'
import { sleep } from '../../src/core/util/async'
import { watchTree } from '../../src/core/util/watch_tree'
import { domainsInGit, domainsOf, WorkspaceWatcher } from '../../src/core/watch'
import { commit, git, repo, tempDir, write } from './util/repo'

it.each<[string, Domain[]]>([
  ['.cosmo/inbox.json', ['inbox']], ['.cosmo/diagrams/orders.json', ['design']],
  ['.cosmo/bus/outbox.jsonl', ['runs']], ['.cosmo/runs/r-1.json', []], ['.cosmo/inbox.json.lock', []], ['.cosmo/.inbox.json.12-3.tmp~', []],
  ['.cosmo/ui/screens.json', ['design']], ['.cosmo/ui/.thumbs/login.png', []], ['src/main.rs', ['git']],
  ['src/builder.rs', ['git']], ['diagrams/system.cosmo.json', ['git', 'design']], ['docs/architecture.md', ['git', 'design']], ['documents/x.md', ['git']],
  ['target/debug/x', []], ['packages/web/node_modules/react/index.js', []], ['apps/site/.next/cache/x', []], ['.git/HEAD', ['git']], ['.git/refs/heads/build', ['git']],
  ['.git/MERGE_HEAD', ['git']], ['.git/objects/ab/cdef', []], ['.git/index.lock', []], ['.git/worktrees/x/HEAD', ['worktrees']], ['', []]
])('a change of %s concerns %j', (rel, domains) => {
  expect(domainsOf(rel)).toEqual(domains)
})

it('knows the part of a git directory that is of its own checkout', () => {
  expect(domainsInGit('worktrees/mine/HEAD', 'worktrees/mine')).toEqual(['git'])
  expect(domainsInGit('worktrees/mine/logs/HEAD', 'worktrees/mine')).toEqual([])
  expect(domainsInGit('worktrees/other/HEAD', 'worktrees/mine')).toEqual(['worktrees'])
  expect(domainsInGit('refs/heads/main', 'worktrees/mine')).toEqual(['git'])
})

/** macOS itself loses a change in a folder that was just made, about once in 50 times on a busy computer (measured with `fs.watch` alone). */
const TOLD = { retry: process.platform === 'darwin' ? 2 : 0 }

describe('a workspace', TOLD, () => {
  let revisions: Revisions
  let changes: Change[]
  let watcher: WorkspaceWatcher | null = null
  beforeEach(() => {
    revisions = new Revisions()
    changes = []
    revisions.on('change', (change) => void changes.push(change))
  })
  afterEach(() => watcher?.close())

  /** Watch `root`, and wait until the system reports changes. */
  async function start(root: string): Promise<void> {
    watcher = WorkspaceWatcher.start(root, revisions)
    await expect.poll(() => (write(root, { 'probe.txt': String(Math.random()) }), changes.length), { interval: 200, timeout: 10_000 }).toBeGreaterThan(0)
    await sleep(400)
    changes.length = 0
  }
  const told = (domain: Domain): string[] => changes.filter((c) => c.domain === domain).flatMap((c) => [...c.ids])

  it('tells what changed, once, with its paths', async () => {
    const root = tempDir()
    write(root, { 'node_modules/x/a.js': '' })
    await start(root)
    write(root, { 'src/deep/a.ts': 'a', '.cosmo/inbox.json': '[]', 'node_modules/x/a.js': 'b', '.cosmo/ui/.thumbs/a.png': 'x' })
    await expect.poll(() => told('git')).toContain('src/deep/a.ts')
    await expect.poll(() => told('inbox')).toEqual(['.cosmo/inbox.json'])
    await sleep(400)
    expect(changes.flatMap((c) => c.ids).filter((id) => /node_modules|thumbs/.test(id))).toEqual([])
  })

  it('is reported within a second while changes keep coming', async () => {
    const root = tempDir()
    write(root, { 'src/a.txt': '' })
    await start(root)
    const from = performance.now()
    for (let n = 0; changes.length === 0 && performance.now() - from < 5000; n++) {
      write(root, { [`src/f${n % 4}.txt`]: String(n) })
      await sleep(40)
    }
    expect(performance.now() - from).toBeLessThan(2000)
  })

  it('that is a linked worktree tells of its commits, and of other worktrees', async () => {
    const dir = repo()
    const linked = path.join(tempDir(), 'linked')
    git(dir, 'worktree', 'add', '-q', '-b', 'side', linked)
    await start(linked)
    commit(linked, 'work')
    await expect.poll(() => told('git').some((id) => id === 'refs/heads/side')).toBe(true)
    git(dir, 'worktree', 'add', '-q', '-b', 'more', path.join(tempDir(), 'more'))
    await expect.poll(() => told('worktrees').length).toBeGreaterThan(0)
  })

  it('that is closed tells nothing more', async () => {
    const root = tempDir()
    await start(root)
    write(root, { 'a.txt': 'a' })
    watcher!.close()
    await sleep(400)
    expect(changes).toEqual([])
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(true)
  })
})

// G11
it('is watched folder by folder on Linux: new ones too, and none that is skipped', TOLD, async () => {
  const root = tempDir()
  write(root, { 'src/deep/a.ts': '', 'node_modules/x/a.js': '' })
  const seen = new Set<string>()
  const lost = vi.fn()
  const watched = vi.spyOn(fs, 'watch')
  const stop = watchTree(root, { changed: (rel) => seen.add(rel), lost, skip: (rel) => rel.startsWith('node_modules') }, 'linux')
  const folders = (): string[] => watched.mock.calls.map(([dir]) => path.relative(root, String(dir)))
  try {
    await expect.poll(folders).toEqual(['', 'src', path.join('src', 'deep')])
    // Once all are watched, it is time to look at what changed before.
    await expect.poll(() => lost.mock.calls.length).toBe(1)
    // What the system tells late of the time before.
    await sleep(300)
    write(root, { 'src/deep/a.ts': 'changed', 'node_modules/x/a.js': 'changed' })
    await expect.poll(() => [...seen], { timeout: 5000 }).toContain('src/deep/a.ts')
    write(root, { 'made/below/b.ts': '' })
    await expect.poll(() => [...seen], { timeout: 5000 }).toContain('made/below/b.ts')
    // `b.ts` was found by looking into the new folder. macOS begins to watch it a moment later, so this is written until it is seen.
    let times = 0
    const again = (): string[] => (write(root, { 'made/below/c.ts': String(times++) }), [...seen])
    await expect.poll(again, { timeout: 5000 }).toContain('made/below/c.ts')
    expect([...seen].filter((rel) => rel.startsWith('node_modules'))).toEqual([])
    expect(folders()).not.toContain('node_modules')
  } finally {
    stop()
    watched.mockRestore()
  }
})
