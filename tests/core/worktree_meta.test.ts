import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { git, repo, tempDir, write } from './util/repo'
import { workspace_trust } from '../../src/core/config'
import { gitStarts } from '../../src/core/process'
import { Store } from '../../src/core/store'
import * as meta from '../../src/core/worktree_meta'

const { displayName, forget, key, load, mainCheckout, Meta, MetaFile, mutedAt, parseStatus, update, updateFile, worktreeOf } = meta

it('names a worktree after what the user typed, its branch, or its folder', () => {
  const name = (own: string | null, branch: string | null): string => displayName({ ...Meta.default(), name: own }, branch, '/w/repo-1/feature-x')
  expect([name(null, 'feature/x'), name(null, null), name(' 🚀 launch ', 'feature/x'), name('  ', 'b')]).toEqual(['feature/x', 'feature-x', '🚀 launch', 'b'])
})

it('reads statuses by id, label and other names', () => {
  expect(['In Review', 'done', 'todo', 'Waiting on QA!', '  ', '--', 'x'.repeat(50)].map(parseStatus)).toEqual(['in-review', 'completed', 'todo', 'waiting-on-qa', null, null, 'x'.repeat(32)])
})

describe('the nesting', () => {
  it('lists what is under a worktree, and refuses a loop', () => {
    const file = new MetaFile()
    const nest = (child: string, parent: string): unknown => file.worktrees.set(key(child), { ...Meta.default(), parent: key(parent) })
    nest('/w/b', '/w/a')
    nest('/w/c', '/w/b')
    nest('/w/d', '/w/a/')
    expect(file.children('/w/a')).toEqual([key('/w/b'), key('/w/d')])
    expect(file.descendants('/w/a').sort()).toEqual(['/w/b', '/w/c', '/w/d'].map(key))
    expect([file.wouldCycle('/w/a', '/w/c'), file.wouldCycle('/w/a', '/w/a'), file.wouldCycle('/w/c', '/w/a')]).toEqual([true, true, false])
    // One that is in the file already does not hang it.
    nest('/w/a', '/w/c')
    expect(file.descendants('/w/a')).toHaveLength(3)
  })
})

describe('the file', () => {
  it('holds only what was set, and nothing of a worktree that is gone', () => {
    const store = new Store(tempDir())
    const [a, b] = ['a', 'b'].map((name) => path.join(store.root(), name)) as [string, string]
    update(store, a, (m) => Object.assign(m, { comment: 'reproduced', status: parseStatus('review') }))
    update(store, b, (m) => (m.parent = key(a)))
    expect(load(store).get(a)).toMatchObject({ comment: 'reproduced', status: 'in-review', pinned: false })
    expect(JSON.parse(fs.readFileSync(store.path('worktrees/meta.json'), 'utf8'))).toEqual({
      setup: 'run', worktrees: { [key(a)]: { comment: 'reproduced', status: 'in-review' }, [key(b)]: { parent: key(a) } }
    })
    // A copy: changing it changes nothing.
    load(store).get(a).pinned = true
    expect(load(store).get(a).pinned).toBe(false)
    update(store, a, (m) => Object.assign(m, Meta.default(), { pinned: true }))
    forget(store, a)
    expect(load(store).worktrees.size).toBe(0)
  })

  // F3
  it('of a newer version stays readable, value by value', () => {
    const file = MetaFile.from({ setup: 'once', worktrees: { '/w': { origin: 'mcp', pinned: true, comment: 7, shown: 'maybe', pr: 4 } } })
    expect(file.setup).toBe('ask')
    expect(file.get('/w')).toEqual({ ...Meta.default(), pinned: true, pr: 4 })
    expect(MetaFile.from({}).setup).toBe('run')
    expect(MetaFile.from({ setup: 'skip' }).setup).toBe('skip')
  })

  // F1
  it('that is damaged is not written over', () => {
    const store = new Store(tempDir())
    write(store.root(), { 'worktrees/meta.json': '{ damaged' })
    expect(() => update(store, '/w', (m) => (m.pinned = true))).toThrow('is not valid JSON')
    expect(fs.readdirSync(store.path('worktrees')).some((name) => name.startsWith('meta.json.corrupt-'))).toBe(true)
  })
})

it('mutes a worktree with all that is in it, and no other', () => {
  const store = new Store(tempDir())
  const muted = path.join(store.root(), 'wt')
  updateFile(store, (file) => file.worktrees.set(key(muted), { ...Meta.default(), muted: true }))
  expect(['wt', 'wt/src/deep', 'wt-2', ''].map((name) => mutedAt(store, path.join(store.root(), name)))).toEqual([true, true, false, false])
})

// S1
it('finds the checkouts of a folder without git', () => {
  const root = repo()
  const linked = path.join(tempDir(), 'wt')
  git(root, 'worktree', 'add', '-q', '-b', 'x', linked)
  write(linked, { 'src/a.ts': '' })
  workspace_trust.setTrusted(root, false)
  const starts = gitStarts()
  expect([mainCheckout(path.join(linked, 'src')), worktreeOf(path.join(linked, 'src')), mainCheckout(root)]).toEqual([root, linked, root])
  expect([mainCheckout(tempDir()), worktreeOf('/')]).toEqual([null, null])
  expect(gitStarts()).toBe(starts)
})
