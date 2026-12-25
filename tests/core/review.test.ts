import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { status } from '../../src/core/git'
import { discard, stage } from '../../src/core/git_ops'
import { amendLast, commitFiles, hasMoved } from '../../src/core/review/commit'
import { keeping } from '../../src/core/review/keep'
import { bringIn, mergeInto } from '../../src/core/review/merge'
import { applyPatch, partOf } from '../../src/core/review/patch'
import { changeParts, changesSince, filePatch } from '../../src/core/review/parts'
import { workspace_trust } from '../../src/core/config'
import { commit, git, read, repo, tempDir, write } from './util/repo'

const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`)
const text = (lines: string[]): string => `${lines.join('\n')}\n`
const staged = (root: string, file: string): string => `${git(root, 'show', `:${file}`)}\n`

/** A file with two changes far enough apart to be two hunks, and one line replaced in each. */
function twoChanges(): string {
  const root = repo()
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`)
  commit(root, 'start', { 'a.txt': text(lines) })
  write(root, { 'a.txt': text(lines.map((line, i) => (i === 1 ? 'TWO' : i === 24 ? 'TWENTY-FIVE' : line))) })
  return root
}

describe('the parts of a checkout', () => {
  it('tells what is committed, staged and changed beside that, each with its own lines', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': text(TEN) })
    const since = git(root, 'rev-parse', 'HEAD').trim()
    commit(root, 'more', { 'a.txt': text([...TEN, 'eleven']) })
    write(root, { 'a.txt': text([...TEN, 'eleven', 'twelve']) })
    git(root, 'add', 'a.txt')
    write(root, { 'a.txt': text(['ONE', ...TEN.slice(1), 'eleven', 'twelve']) })
    write(root, { 'new.txt': 'x\ny\n' })
    write(root, { '.cosmo/tasks.json': '{}' })
    const parts = await changeParts(root, since)
    const brief = (list: typeof parts.staged) => list.map(({ path: file, added, removed }) => [file, added, removed])
    expect(brief(parts.committed)).toEqual([['a.txt', 1, 0]])
    expect(brief(parts.staged)).toEqual([['a.txt', 1, 0]])
    expect(brief(parts.changed)).toEqual([['a.txt', 1, 1], ['new.txt', 2, 0]])
    expect((await changesSince(root, since)).map(({ path: file, added, removed }) => [file, added, removed])).toEqual([['a.txt', 3, 1], ['new.txt', 2, 0]])
  })
})

describe('picking lines of a patch', () => {
  it('stages one hunk and leaves the other', async () => {
    const root = twoChanges()
    const patch = await filePatch(root, { path: 'a.txt', old_path: null }, { part: 'changed', since: null })
    await applyPatch(root, partOf(patch, { removed: [[25, 25]], added: [[25, 25]] }, false)!, 'index', false)
    expect(staged(root, 'a.txt')).toContain('TWENTY-FIVE')
    expect(staged(root, 'a.txt')).toContain('line 2\n')
    const rest = await filePatch(root, { path: 'a.txt', old_path: null }, { part: 'staged', since: null })
    await applyPatch(root, partOf(rest, { removed: [[25, 25]], added: [[25, 25]] }, true)!, 'index', true)
    expect(git(root, 'diff', '--cached')).toBe('')
  })

  it('takes single lines, and throws away only what was picked', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': text(TEN) })
    write(root, { 'a.txt': text(['line 1', 'new a', 'new b', ...TEN.slice(2)]) })
    const patch = await filePatch(root, { path: 'a.txt', old_path: null }, { part: 'changed', since: null })
    await applyPatch(root, partOf(patch, { removed: [], added: [[3, 3]] }, false)!, 'index', false)
    expect(staged(root, 'a.txt')).toBe(text(['line 1', 'line 2', 'new b', ...TEN.slice(2)]))
    git(root, 'reset', '-q')
    await applyPatch(root, partOf(patch, { removed: [[2, 2]], added: [[2, 2]] }, true)!, 'files', true)
    expect(read(root, 'a.txt')).toBe(text(['line 1', 'line 2', 'new b', ...TEN.slice(2)]))
  })

  it('keeps bytes that are no UTF-8, Windows line ends and a missing last line end', async () => {
    const root = repo()
    const bytes = (word: string): Buffer => Buffer.concat([Buffer.from('caf\r\n'), Buffer.from([0xe9, 0x0d, 0x0a]), Buffer.from(word)])
    fs.writeFileSync(path.join(root, 'b.txt'), bytes('end'))
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'start')
    fs.writeFileSync(path.join(root, 'b.txt'), bytes('other end'))
    const patch = await filePatch(root, { path: 'b.txt', old_path: null }, { part: 'changed', since: null })
    await applyPatch(root, partOf(patch, { removed: [[3, 3]], added: [[3, 3]] }, true)!, 'files', true)
    expect(fs.readFileSync(path.join(root, 'b.txt'))).toEqual(bytes('end'))
  })

  it('says when none of the lines are there, and works whatever the settings for diffs are', async () => {
    const root = twoChanges()
    git(root, 'config', 'diff.noprefix', 'true')
    git(root, 'config', 'diff.mnemonicPrefix', 'true')
    const patch = await filePatch(root, { path: 'a.txt', old_path: null }, { part: 'changed', since: null })
    expect(partOf(patch, { removed: [[9, 9]], added: [] }, false)).toBeNull()
    await applyPatch(root, partOf(patch, { removed: [[2, 2]], added: [[2, 2]] }, false)!, 'index', false)
    expect(staged(root, 'a.txt')).toContain('TWO')
  })
})

describe('throwing away', () => {
  it('can be undone for changed, new and deleted files', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': 'a\n' })
    commit(root, 'second', { 'gone.txt': 'gone\n' })
    write(root, { 'a.txt': 'changed\n' })
    write(root, { 'dir/new.sh': '#!/bin/sh\n' })
    fs.chmodSync(path.join(root, 'dir/new.sh'), 0o755)
    fs.rmSync(path.join(root, 'gone.txt'))
    const files = ['a.txt', 'dir/new.sh', 'gone.txt']
    const back = await keeping(root, files, async () => {
      for (const file of files) await discard(root, file)
    })
    expect(await status(root)).toEqual([])
    expect(await back()).toEqual({ left: [] })
    expect(read(root, 'a.txt')).toBe('changed\n')
    // Windows has no such permissions.
    if (process.platform !== 'win32') expect(fs.statSync(path.join(root, 'dir/new.sh')).mode & 0o777).toBe(0o755)
    expect(fs.existsSync(path.join(root, 'gone.txt'))).toBe(false)
  })

  it('leaves a file alone that somebody wrote since', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': 'a\n' })
    write(root, { 'a.txt': 'mine\n' })
    const back = await keeping(root, ['a.txt'], () => discard(root, 'a.txt'))
    write(root, { 'a.txt': 'of an agent\n' })
    expect(await back()).toEqual({ left: ['a.txt'] })
    expect(read(root, 'a.txt')).toBe('of an agent\n')
  })
})

describe('committing', () => {
  it('commits only the named files, with what others staged left staged, and takes it back', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': 'a\n' })
    write(root, { 'a.txt': 'mine\n' })
    write(root, { 'mine.txt': 'mine\n' })
    write(root, { 'other.txt': 'other\n' })
    await stage(root, ['other.txt'])
    const made = await commitFiles(root, 'My work\n\nBody', ['a.txt', 'mine.txt'])
    expect(made).toMatchObject({ subject: 'My work', files: 2 })
    expect(git(root, 'show', '--format=', '--name-only', 'HEAD').trim().split('\n')).toEqual(['a.txt', 'mine.txt'])
    expect(git(root, 'diff', '--cached', '--name-only').trim()).toBe('other.txt')
    await made.undo!()
    expect(git(root, 'log', '-1', '--format=%s').trim()).toBe('start')
    expect(git(root, 'diff', '--cached', '--name-only').trim()).toBe('other.txt')
    expect(read(root, 'a.txt')).toBe('mine\n')
  })

  it('changes the last commit, and puts the one before back with what was staged', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': 'a\n' })
    commit(root, 'secnd', { 'b.txt': 'b\n' })
    const before = git(root, 'rev-parse', 'HEAD')
    write(root, { 'a.txt': 'staged\n' })
    git(root, 'add', 'a.txt')
    write(root, { 'b.txt': 'open\n' })
    const back = await amendLast(root, 'second')
    expect(git(root, 'show', '--format=%s', '--name-only', 'HEAD').trim().split('\n').filter(Boolean)).toEqual(['second', 'a.txt', 'b.txt'])
    await back()
    expect(git(root, 'rev-parse', 'HEAD')).toBe(before)
    expect((await status(root)).map(({ code, path }) => `${code} ${path}`).sort()).toEqual([' M b.txt', 'M  a.txt'])
    const later = await amendLast(root, '')
    commit(root, 'third', { 'c.txt': 'c\n' })
    await expect(later()).rejects.toThrow('newer commit')
  })

  it('leaves staged what was staged when a check of the repository refuses it', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    write(root, { '.git/hooks/pre-commit': '#!/bin/sh\necho no >&2\nexit 1\n', 'a.txt': 'a2\n', 'b.txt': 'b2\n', 'new.txt': 'n\n' })
    fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755)
    const codes = async (): Promise<string[]> => (await status(root)).map(({ code, path }) => `${code} ${path}`).sort()
    await expect(commitFiles(root, 'All', null)).rejects.toThrow()
    expect(await codes()).toEqual([' M a.txt', ' M b.txt', '?? new.txt'])
    git(root, 'add', 'b.txt')
    await expect(commitFiles(root, 'Mine', ['a.txt', 'b.txt'])).rejects.toThrow()
    expect(await codes()).toEqual([' M a.txt', '?? new.txt', 'M  b.txt'])
    await expect(commitFiles(root, 'Staged', null)).rejects.toThrow()
    expect(await codes()).toEqual([' M a.txt', '?? new.txt', 'M  b.txt'])
  })

  it('takes back the very first commit, but not one that has another on top', async () => {
    const root = tempDir()
    git(root, 'init', '-q', '-b', 'main')
    workspace_trust.setTrusted(root, true)
    write(root, { 'a.txt': 'a\n' })
    const first = await commitFiles(root, 'First', null)
    expect(first.files).toBe(1)
    await first.undo!()
    expect((await status(root)).map(({ code }) => code)).toEqual(['??'])
    const again = await commitFiles(root, 'First', null)
    commit(root, 'second', { 'b.txt': 'b\n' })
    await expect(again.undo!()).rejects.toThrow('newer commit')
  })
})

describe('merging here', () => {
  function branches(other: string): { root: string; wt: string } {
    const root = repo()
    commit(root, 'start', { 'a.txt': text(TEN) })
    const wt = path.join(tempDir(), 'wt')
    git(root, 'worktree', 'add', '-q', '-b', 'feature', wt)
    commit(wt, 'branch', { 'a.txt': text(['of the branch', ...TEN.slice(1)]) })
    commit(root, 'main', { 'a.txt': text([other, ...TEN.slice(1)]) })
    return { root, wt }
  }

  it('merges into the base where it is checked out, and can be undone', async () => {
    const { root } = branches('line 1')
    const head = git(root, 'rev-parse', 'HEAD')
    const { undo } = await mergeInto(root, 'feature', 'main')
    expect(read(root, 'a.txt')).toContain('of the branch')
    await undo()
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('changes nothing on a conflict and names the files', async () => {
    const { root } = branches('of main')
    await expect(mergeInto(root, 'feature', 'main')).rejects.toMatchObject({ kind: 'merge_conflicts', data: { files: ['a.txt'], branch: 'feature', into: 'main' } })
    expect(await status(root)).toEqual([])
  })

  it('brings the base into the branch, and leaves conflicts there to be solved', async () => {
    const { wt } = branches('of main')
    expect(await bringIn(wt, 'main')).toBe(false)
    expect((await changeParts(wt, null)).conflict.map(({ path: file }) => file)).toEqual(['a.txt'])
  })

  it('knows a branch that never had a commit from one whose work is merged', async () => {
    const root = repo()
    commit(root, 'start', { 'a.txt': 'a\n' })
    git(root, 'branch', 'fresh')
    const wt = path.join(tempDir(), 'wt')
    git(root, 'worktree', 'add', '-q', '-b', 'worked', wt)
    commit(wt, 'work', { 'b.txt': 'b\n' })
    git(root, 'merge', '-q', 'worked')
    expect([await hasMoved(root, 'fresh'), await hasMoved(root, 'worked')]).toEqual([false, true])
  })
})
