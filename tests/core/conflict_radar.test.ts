import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { commit, git, read, repo, tempDir, write } from './util/repo'
import { workspace_trust } from '../../src/core/config'
import * as radar from '../../src/core/conflict_radar'
import { baseLines, parseDiff, span, type Footprint, type Touch } from '../../src/core/conflict_radar/footprint'
import { gitStarts } from '../../src/core/process'

const { compare, headsUp, RadarCache, Report, Scanner, spansClash } = radar
const lines = (...spans: [number, number][]): Touch => ({ kind: 'lines', spans: spans.map(([start, count]) => span(start, count)) })
const print = (files: Record<string, Touch>): Footprint => ({ base: 'm', files: new Map(Object.entries(files)) })

describe('two changes', () => {
  it('meet when no unchanged line lies between them', () => {
    const clash = (a: [number, number], b: [number, number]): boolean => {
      const met = spansClash(span(...a), span(...b))
      expect(spansClash(span(...b), span(...a))).toBe(met)
      return met
    }
    expect([clash([5, 1], [5, 1]), clash([5, 1], [6, 1]), clash([5, 0], [6, 1]), clash([5, 0], [5, 1]), clash([5, 0], [5, 0]), clash([3, 10], [8, 1])]).toEqual(Array(6).fill(true))
    expect([clash([5, 1], [7, 1]), clash([5, 0], [6, 0]), clash([1, 2], [4, 2])]).toEqual(Array(3).fill(false))
    expect([baseLines(span(5, 3)), baseLines(span(5, 0)), baseLines(span(0, 0))]).toEqual([[5, 7], [5, 6], [1, 1]])
  })

  it('are compared file by file, conflicts first', () => {
    const a = print({ 'x.rs': lines([1, 1], [10, 2]), 'y.rs': lines([1, 1]), 'n.rs': { kind: 'added' }, 'd.rs': { kind: 'deleted' }, 'logo': { kind: 'whole' }, 'only-a': { kind: 'added' }, 'both-gone': { kind: 'deleted' } })
    const b = print({ 'x.rs': lines([11, 1]), 'y.rs': lines([50, 1]), 'n.rs': { kind: 'added' }, 'd.rs': lines([2, 1]), 'logo': { kind: 'whole' }, 'both-gone': { kind: 'deleted' } })
    const kinds = (moved: Set<string> | null): string[] => compare(a, b, moved).map((c) => `${c.path} ${c.kind}`)
    expect(kinds(new Set())).toEqual(['d.rs delete_edit', 'logo binary', 'n.rs both_added', 'x.rs lines', 'y.rs same_file'])
    expect(compare(a, b, new Set()).find((c) => c.path === 'x.rs')?.lines).toEqual([[10, 11], [11, 11]])
    // Lines that do not count from the same text.
    expect(kinds(new Set(['x.rs']))).toContain('x.rs same_file')
    expect(kinds(null)).toContain('x.rs same_file')
  })
})

it('reads a diff without context', () => {
  const diff = [
    'diff --git a/src/a b.rs b/src/a b.rs\nindex 1..2 100644\n--- a/src/a b.rs\t\n+++ b/src/a b.rs\t\n@@ -3 +3 @@ fn x\n-a\n+b\n@@ -10,0 +11,2 @@\n+c\n+deleted file mode\n@@ -20,4 +22,0 @@\n-e',
    'diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+x',
    'diff --git a/old.txt b/old.txt\ndeleted file mode 100644\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-x',
    'diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ',
    'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755',
    'diff --git a/.cosmo/memory/x.md b/.cosmo/memory/x.md\n--- a/.cosmo/memory/x.md\n+++ b/.cosmo/memory/x.md\n@@ -1 +1 @@\n-a\n+b\n'
  ].join('\n')
  expect(Object.fromEntries(parseDiff(diff))).toEqual({
    'src/a b.rs': lines([3, 1], [10, 0], [20, 4]), 'new.txt': { kind: 'added' }, 'old.txt': { kind: 'deleted' }, 'logo.png': { kind: 'whole' }
  })
})

describe('worktrees', () => {
  const numbered = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('')
  const edit = (dir: string, name: string, line: number, to: string): void => {
    const all = read(dir, name).split('\n')
    all[line - 1] = to
    write(dir, { [name]: all.join('\n') })
  }

  /** Two worktrees of one repository with `app.rs` (40 lines) and `other.rs` (5). */
  function setUp(): { root: string; one: string; two: string; both: radar.Checkout[] } {
    const root = repo()
    commit(root, 'init', { 'app.rs': numbered(40), 'other.rs': numbered(5) })
    const [one, two] = ['one', 'two'].map((name) => {
      const dir = path.join(tempDir(), name)
      git(root, 'worktree', 'add', '-q', '-b', `feat/${name}`, dir)
      return dir
    }) as [string, string]
    return { root, one, two, both: [{ id: 'one', path: one }, { id: 'two', path: two }] }
  }

  it('that change the same lines, or add the same file, meet', async () => {
    const { one, two, both } = setUp()
    edit(one, 'app.rs', 12, 'one')
    git(one, 'commit', '-q', '-am', 'one')
    edit(two, 'app.rs', 13, 'two')
    edit(two, 'other.rs', 2, 'two only')
    write(one, { 'notes.md': 'new\n', 'same.md': 'same\n', '.cosmo/x': '1' })
    write(two, { 'notes.md': 'other\n', 'same.md': 'same\n', '.cosmo/x': '2' })
    // The user's settings do not change what is read.
    git(one, 'config', 'diff.noprefix', 'true')
    git(one, 'config', 'diff.mnemonicPrefix', 'true')
    const scanner = new Scanner()
    const [meeting, ...others] = await scanner.scan(both, 'main')
    expect(others).toEqual([])
    expect(meeting?.clashes).toEqual([{ path: 'app.rs', kind: 'lines', lines: [[12, 12], [13, 13]] }, { path: 'notes.md', kind: 'both_added', lines: null }])

    // G16: nothing changed, so only the two checkouts are looked at.
    const starts = gitStarts()
    expect((await scanner.scan(both, 'main'))[0]).toBe(meeting)
    expect(gitStarts() - starts).toBeLessThanOrEqual(3)
  })

  it('that change parts far apart share a file only, and nothing in common is no meeting', async () => {
    const { one, two, both } = setUp()
    edit(one, 'app.rs', 3, 'top')
    edit(two, 'other.rs', 1, 'y')
    const scanner = new Scanner()
    expect(await scanner.scan(both, 'main')).toEqual([])
    edit(two, 'app.rs', 35, 'bottom')
    expect((await scanner.scan(both, 'main'))[0]?.clashes).toEqual([{ path: 'app.rs', kind: 'same_file', lines: null }])
  })

  it('from different points of the base compare the files that did not move between them', async () => {
    const { root, one, two, both } = setUp()
    edit(root, 'other.rs', 1, 'main moved')
    git(root, 'commit', '-q', '-am', 'main')
    git(two, 'merge', '-q', '--ff-only', 'main')
    for (const [dir, text] of [[one, 'one'], [two, 'two']] as const) {
      edit(dir, 'app.rs', 20, text)
      edit(dir, 'other.rs', 4, text)
    }
    const [meeting] = await new Scanner().scan(both, 'main')
    expect(meeting?.clashes.map((c) => [c.path, c.kind])).toEqual([['app.rs', 'lines'], ['other.rs', 'same_file']])
  })

  it('that cannot be read are left out', async () => {
    const { one, two, both } = setUp()
    for (const dir of [one, two]) edit(dir, 'app.rs', 1, dir)
    expect(await new Scanner().scan([...both, { id: 'gone', path: '/nowhere' }], 'main')).toHaveLength(1)
    expect(await new Scanner().scan(both, 'nope')).toEqual([])
    const other = repo()
    workspace_trust.setTrusted(other, false)
    const starts = gitStarts()
    expect(await new Scanner().scan([{ id: 'a', path: other }, { id: 'b', path: other }], 'main')).toEqual([])
    expect(gitStarts()).toBe(starts)
  })

  // G16, G10
  it('are watched in the background, and a change is said once', async () => {
    const { one, two, both } = setUp()
    for (const dir of [one, two]) edit(dir, 'app.rs', 1, dir)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const cache = new RadarCache()
      const changed = vi.fn()
      cache.on('change', changed)
      cache.refresh(both, 'main')
      await vi.waitFor(() => expect(cache.get().meetings).toHaveLength(1), { interval: 5 })
      expect(changed).toHaveBeenCalledTimes(1)
      cache.refresh(both, 'main')
      // One asked for while the last one rests is not lost.
      edit(two, 'app.rs', 1, 'line 1')
      edit(two, 'app.rs', 30, 'elsewhere')
      await vi.advanceTimersByTimeAsync(9000)
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), { interval: 5 })
      cache.refresh(both.slice(0, 1), 'main')
      expect(cache.get()).toEqual({ checkouts: [], meetings: [] })
      expect(changed).toHaveBeenCalledTimes(3)
      cache.refresh([], 'main')
      expect(changed).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

it('tells each side its own lines', () => {
  const clash: radar.Clash = { path: 'x.rs', kind: 'lines', lines: [[1, 2], [3, 3]] }
  const report: radar.Report = { checkouts: [{ id: 'a', path: 'a' }, { id: 'b', path: 'b' }], meetings: [{ a: 0, b: 1, clashes: [clash] }] }
  expect(Report.of(report, 'a')).toEqual([['b', [clash]]])
  expect(Report.of(report, 'b')).toEqual([['a', [{ ...clash, lines: [[3, 3], [1, 2]] }]]])
  expect(Report.of(report, 'c')).toEqual([])
  const text = headsUp([['feat/a', Report.of(report, 'b')[0]![1]], ['feat/c', Array.from({ length: 10 }, (_, i) => ({ path: `${i}`, kind: 'both_added' as const, lines: null }))]])
  expect(text).toContain('\nfeat/a:\n- x.rs: lines 3 here, 1-2 there\n')
  expect(text).toContain('- 7: you both add this file\n- and 2 more files\n')
})
