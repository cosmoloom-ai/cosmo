import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, git, read, repo, tempDir, write } from './util/repo'
import * as checkpoints from '../../src/core/checkpoints'
import { workspace_trust } from '../../src/core/config'

const { capture, exists, forget, refName, restore, Restore, undoRefName } = checkpoints
const NOTHING: checkpoints.Restored = { changed: 0, failed: [], undo: null }
const there = (dir: string, name: string): boolean => fs.existsSync(path.join(dir, name))
const leftInTemp = (): string[] => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('cosmo-checkpoint-'))

describe('a rewind', () => {
  // G8
  it('puts every file back, keeps what it undid, and leaves the user\'s index and branch alone', async () => {
    const dir = repo()
    commit(dir, 'files', { '.gitignore': 'build/\n', 'a.txt': 'one\n', 'gone.txt': 'x\n' })
    write(dir, { 'draft.txt': 'draft\n', 'staged.txt': 's\n', '.cosmo/state.json': '1', 'build/out.bin': '1' })
    git(dir, 'add', 'staged.txt')
    const ref = refName('r-1', 4)
    await capture(dir, ref)
    expect([await exists(dir, ref), await exists(dir, refName('r-1', 5))]).toEqual([true, false])

    write(dir, { 'a.txt': 'two\n', 'draft.txt': 'changed\n', 'src/deep/new file.ts': 'x\n', 'build/out.bin': '2', '.cosmo/state.json': '2' })
    fs.rmSync(path.join(dir, 'gone.txt'))
    const undo = undoRefName('r-1')
    expect(await restore(dir, ref, undo)).toEqual({ changed: 4, failed: [], undo })
    expect(['a.txt', 'draft.txt', 'gone.txt', 'build/out.bin', '.cosmo/state.json'].map((name) => read(dir, name))).toEqual(['one\n', 'draft\n', 'x\n', '2', '2'])
    expect(there(dir, 'src')).toBe(false)
    expect(git(dir, 'diff', '--cached', '--name-only')).toBe('staged.txt')
    expect(git(dir, 'branch', '--format=%(refname:short)')).toBe('main')
    expect(git(dir, 'show', `${undo}:a.txt`)).toBe('two')
    expect(git(dir, 'show', `${undo}:src/deep/new file.ts`)).toBe('x')
    // The undo record is a snapshot like the others.
    expect(await restore(dir, ref, undoRefName('r-1'))).toEqual(NOTHING)
    expect((await restore(dir, undo, `${undo}0`)).changed).toBe(4)
    expect([read(dir, 'a.txt'), there(dir, 'gone.txt'), read(dir, 'src/deep/new file.ts')]).toEqual(['two\n', false, 'x\n'])

    await forget(dir, 'r-1')
    expect(git(dir, 'for-each-ref', 'refs/cosmo')).toBe('')
    expect(leftInTemp()).toEqual([])
  })

  it('works in a repository that ignores Cosmo\'s own folder', async () => {
    const dir = repo()
    write(dir, { '.git/info/exclude': '.cosmo/\n', '.cosmo/state.json': '1', 'draft.txt': 'draft\n' })
    const ref = refName('r-1', 1)
    await capture(dir, ref)
    expect(git(dir, 'ls-tree', '--name-only', ref).split('\n')).toEqual(['a.txt', 'draft.txt'])
    write(dir, { 'draft.txt': 'changed\n' })
    expect((await restore(dir, ref, undoRefName('r-1'))).changed).toBe(1)
    expect(read(dir, 'draft.txt')).toBe('draft\n')
  })

  it('sees a change of the same size within the second in which git looked last', async () => {
    const dir = repo()
    git(dir, 'config', 'core.trustctime', 'false')
    const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
    const file = path.join(dir, 'x.txt')
    write(dir, { 'x.txt': 'one\n' })
    fs.utimesSync(file, then, then)
    commit(dir, 'files', {})
    fs.utimesSync(path.join(dir, '.git/index'), then, then)
    write(dir, { 'x.txt': 'two\n' })
    fs.utimesSync(file, then, then)
    const ref = refName('r', 1)
    await capture(dir, ref)
    expect(git(dir, 'show', `${ref}:x.txt`)).toBe('two')
  })

  it('stays in the folder of the session', async () => {
    const dir = repo()
    commit(dir, 'files', { 'app/x.txt': 'one\n', 'docs/x.txt': 'one\n' })
    const app = path.join(dir, 'app')
    const ref = refName('r', 1)
    await capture(app, ref)
    write(dir, { 'app/x.txt': 'two\n', 'app/new/n.txt': 'n\n', 'docs/x.txt': 'two\n', 'docs/added.txt': 'kept\n', 'app2/y.txt': 'y\n' })
    const undo = undoRefName('r')
    expect(await restore(app, ref, undo)).toEqual({ changed: 2, failed: [], undo })
    expect([read(dir, 'app/x.txt'), there(dir, 'app/new'), there(dir, 'app')]).toEqual(['one\n', false, true])
    expect([read(dir, 'docs/x.txt'), read(dir, 'docs/added.txt'), read(dir, 'app2/y.txt')]).toEqual(['two\n', 'kept\n', 'y\n'])
    expect(git(dir, 'show', `${undo}:app/new/n.txt`)).toBe('n')
    // Only files outside it differ now.
    expect(await restore(app, ref, `${undo}0`)).toEqual(NOTHING)
    expect(await exists(dir, `${undo}0`)).toBe(false)
  })

  it('touches nothing when there is no such snapshot, or the present files cannot be kept', async () => {
    const dir = repo()
    write(dir, { 'mine.txt': 'x\n' })
    await expect(restore(dir, refName('r', 9), undoRefName('r'))).rejects.toThrow('no file snapshot for this message: ')
    await expect(new Restore(dir, 'r', 9).run()).rejects.toThrow('no file snapshot')
    const ref = refName('r', 1)
    await capture(dir, ref)
    write(dir, { 'mine.txt': 'later\n', 'new.txt': 'n\n' })
    await expect(restore(dir, ref, 'refs/cosmo/bad..name')).rejects.toThrow('could not keep the current files before the rewind: ')
    expect([read(dir, 'mine.txt'), read(dir, 'new.txt')]).toEqual(['later\n', 'n\n'])
  })

  // G8: a second click does nothing
  it('is done once for two clicks, and never replaces what another one kept', async () => {
    const dir = repo()
    await capture(dir, refName('r', 1))
    write(dir, { 'a.txt': 'agent\n', 'new.txt': 'n\n' })
    const rewind = new Restore(dir, 'r', 1)
    const [first, second] = await Promise.all([rewind.run(), rewind.run()])
    expect(first).toMatchObject({ changed: 2, failed: [] })
    expect(second).toBe(first)
    expect(git(dir, 'show', `${first.undo}:a.txt`)).toBe('agent')
    write(dir, { 'a.txt': 'later\n' })
    await expect(restore(dir, refName('r', 1), first.undo!)).rejects.toThrow('could not keep the current files before the rewind: ')
    expect([read(dir, 'a.txt'), git(dir, 'show', `${first.undo}:a.txt`)]).toEqual(['later\n', 'agent'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('goes on past a file it cannot delete, and names it', async () => {
    const dir = repo()
    const [ref, before] = [refName('r', 1), read(dir, 'a.txt')]
    await capture(dir, ref)
    write(dir, { 'a.txt': 'two\n', 'locked/new.txt': 'n\n', 'open.txt': 'o\n' })
    fs.chmodSync(path.join(dir, 'locked'), 0o555)
    const done = await restore(dir, ref, undoRefName('r'))
    fs.chmodSync(path.join(dir, 'locked'), 0o755)
    expect(done).toMatchObject({ changed: 2, failed: [expect.stringMatching(/^locked\/new\.txt: /)] })
    expect([read(dir, 'a.txt'), there(dir, 'open.txt'), there(dir, 'locked/new.txt')]).toEqual([before, false, true])
  })

  it('works before the first commit, and forgets where there is no repository', async () => {
    const [dir, plain] = [tempDir(), tempDir()]
    workspace_trust.setTrusted(dir, true)
    workspace_trust.setTrusted(plain, true)
    git(dir, 'init', '-q')
    write(dir, { 'a.txt': 'a\n' })
    const ref = refName('r', 1)
    await capture(dir, ref)
    write(dir, { 'a.txt': 'b\n' })
    expect((await restore(dir, ref, undoRefName('r'))).changed).toBe(1)
    expect(read(dir, 'a.txt')).toBe('a\n')
    await forget(plain, 'r')
    await expect(capture(plain, ref)).rejects.toThrow('not a git repository')
  })

  // G3
  it.skipIf(process.platform === 'win32')('starts no program the repository names', async () => {
    const dir = repo()
    const [ran, tool] = [path.join(tempDir(), 'ran'), path.join(tempDir(), 'tool.sh')]
    fs.writeFileSync(tool, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
    git(dir, 'config', 'core.fsmonitor', tool)
    const hooks = path.join(dir, '.git/hooks')
    fs.mkdirSync(hooks, { recursive: true })
    for (const hook of ['reference-transaction', 'post-index-change']) fs.copyFileSync(tool, path.join(hooks, hook))
    git(dir, 'status')
    expect(fs.existsSync(ran)).toBe(true)
    fs.rmSync(ran)
    await capture(dir, refName('r', 1))
    write(dir, { 'a.txt': 'changed\n' })
    await restore(dir, refName('r', 1), undoRefName('r'))
    await forget(dir, 'r')
    expect(fs.existsSync(ran)).toBe(false)
  })
})

it('names its refs safely, and the sessions in the way', () => {
  expect([refName('r-ab12', 7), refName('a b/../c', 1)]).toEqual(['refs/cosmo/checkpoints/r-ab12/7', 'refs/cosmo/checkpoints/a_b____c/1'])
  expect(undoRefName('a b')).toMatch(/^refs\/cosmo\/checkpoints\/a_b\/undo-\d+$/)
  const inUse = new checkpoints.InUse(['Fix login', 'Tests'])
  expect(inUse.kind).toBe('in_use')
  expect(inUse.message).toMatch(/: Fix login, Tests$/)
})
