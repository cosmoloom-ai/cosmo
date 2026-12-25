import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Store } from '../../src/core/store'
import { openPulls } from '../../src/core/worktree_create'
import { key as keyOf, Meta, updateFile } from '../../src/core/worktree_meta'
import { tellOfChecks } from '../../src/main/git/check_news'
import { Counts } from '../../src/main/git/counts'
import { Forges } from '../../src/main/git/forge'
import type { PullFollows } from '../../src/main/git/pull_follow'
import { Pulls } from '../../src/main/git/pulls'
import type { Messages } from '../../src/main/messages'
import type { Live, LiveUpdate } from '../../src/shared/ipc'
import type { PullBrief } from '../../src/shared/review'
import { tempDir } from '../core/util/repo'

describe('the notice that checks failed', () => {
  const pull: PullBrief = { number: 7, title: 'Gift cards', url: '', state: 'open', draft: false, checks: { passed: 1, failed: 2, running: 0 }, review: '', conflicts: false }

  it('comes for a worktree, and not for one that is muted, of a project that was closed, or that an agent repairs', async () => {
    const store = new Store(tempDir())
    const [loud, quiet] = ['loud', 'quiet'].map((name) => path.join(store.root(), name)) as [string, string]
    updateFile(store, (file) => {
      file.worktrees.set(keyOf(loud), Meta.default())
      file.worktrees.set(keyOf(quiet), { ...Meta.default(), muted: true })
    })
    const [pulls, tell] = [new Pulls(() => true), vi.fn()]
    const git = { pulls, workspaces: { find: (root: string) => (root === store.root() ? { root, ws: { store } } : undefined) } }
    const follows = { all: () => [{ on: true, number: 8 }] } as unknown as PullFollows
    tellOfChecks(git as unknown as Parameters<typeof tellOfChecks>[0], follows, { tell } as unknown as Messages)
    pulls.emit('failed', { root: store.root(), top: loud, pull: { ...pull, number: 8 } })
    pulls.emit('failed', { root: store.root(), top: quiet, pull })
    pulls.emit('failed', { root: '/closed', top: loud, pull })
    pulls.emit('failed', { root: store.root(), top: loud, pull })
    await vi.waitFor(() => expect(tell).toHaveBeenCalled())
    // The one that is told of came last: the others had their time.
    expect(tell).toHaveBeenCalledTimes(1)
    expect(tell.mock.calls[0]![0]).toMatchObject({ detail: 'Gift cards', tone: 'err', on: { root: store.root(), page: { place: 'git', view: 'pulls', item: 'github:7' } } })
  })
})

describe('the numbers on the tabs of the Git page', () => {
  interface Key { root: string; cwd: string; source: string; closed?: boolean }
  const start = () => {
    const forges = new Forges(() => Promise.reject(new Error('A number asks nobody.')))
    const counts = new Counts(forges)
    let send: (update: LiveUpdate<number>) => void = () => {}
    const list: Live<Key, number> = { open: (_key, next) => ((send = next), () => {}) }
    return { forges, counts, list: counts.counting('issues', list, ({ closed }, n) => (closed ? null : { n, more: false })), read: (n: number) => send({ set: n }) }
  }
  const key = { root: '/shop', cwd: '/shop', source: 'github' }

  it('are the lengths of the lists that were read, and say when there may be more', () => {
    const { counts, list, read } = start()
    expect(counts.of('/shop')).toEqual([])
    list.open(key, () => {})
    read(12)
    expect(counts.of('/shop')).toEqual([{ part: 'issues', cwd: '/shop', source: 'github', n: 12, more: false }])
    read(50)
    expect(counts.of('/shop')[0]).toMatchObject({ n: 50, more: true })
    list.open({ ...key, closed: true }, () => {})
    read(3)
    expect(counts.of('/shop')[0]).toMatchObject({ n: 50 })
    expect(counts.of('/other')).toEqual([])
    openPulls.emit('read', { root: '/shop', n: 4 })
    expect(counts.of('/shop')).toContainEqual({ part: 'pulls', cwd: '/shop', source: 'github', n: 4, more: false })
  })

  it('are forgotten when something was done and nobody looks at the list', () => {
    const { forges, counts, list, read } = start()
    const close = list.open(key, () => {})
    read(12)
    forges.emit('change', { root: '/shop' })
    expect(counts.of('/shop')).toHaveLength(1)
    close()
    forges.emit('change', { root: '/other' })
    expect(counts.of('/shop')).toHaveLength(1)
    forges.emit('change', { root: '/shop' })
    expect(counts.of('/shop')).toEqual([])
  })
})
