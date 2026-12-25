import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import * as git from '../../src/core/git'
import * as ops from '../../src/core/git_ops'
import { commit, git as sh, read, repo, tempDir, write } from './util/repo'

const codes = async (dir: string): Promise<string[]> => (await git.status(dir)).map((c) => `${c.code} ${c.path}`).sort()

it('stages everything in a repository that ignores Cosmo\'s own folder', async () => {
  const dir = repo()
  write(dir, { '.git/info/exclude': '.cosmo/\n', 'a.txt': 'a2\n', 'new.txt': 'n\n', '.cosmo/s.json': '{}' })
  await ops.stageAll(dir)
  expect(await codes(dir)).toEqual(['A  new.txt', 'M  a.txt'])
})

it('waits for another program that holds the index, and leaves its lock alone', async () => {
  const dir = repo()
  const lock = path.join(dir, '.git/index.lock')
  write(dir, { 'a.txt': 'a2\n', '.git/index.lock': '' })
  setTimeout(() => fs.rmSync(lock), 400)
  await ops.stage(dir, ['a.txt'])
  expect(await codes(dir)).toEqual(['M  a.txt'])

  write(dir, { 'a.txt': 'a3\n', '.git/index.lock': '' })
  await expect(ops.stage(dir, ['a.txt'])).rejects.toThrow(/index\.lock/)
  expect(fs.existsSync(lock)).toBe(true)
})

it('stages, unstages and discards', async () => {
  const dir = repo()
  write(dir, { 'a.txt': 'a2\n', 'new file.txt': 'n\n', '.cosmo/s.json': '{}', 'star[1].txt': '', 'star1.txt': '' })
  await ops.stage(dir, ['new file.txt', 'star[1].txt'])
  expect(await codes(dir)).toEqual([' M a.txt', '?? .cosmo/s.json', '?? star1.txt', 'A  new file.txt', 'A  star[1].txt'])
  await ops.unstage(dir, ['new file.txt'])
  expect(await codes(dir)).toContain('?? new file.txt')
  await ops.stageAll(dir)
  expect(await codes(dir)).toEqual(['?? .cosmo/s.json', 'A  new file.txt', 'A  star1.txt', 'A  star[1].txt', 'M  a.txt'])
  await ops.unstage(dir, ['new file.txt', 'star[1].txt', 'star1.txt', 'a.txt'])
  await ops.discard(dir, 'a.txt')
  await ops.discard(dir, 'new file.txt')
  expect(read(dir, 'a.txt')).toBe('a\n')
  expect(fs.existsSync(path.join(dir, 'new file.txt'))).toBe(false)

  write(dir, { 'a.txt': 'staged\n' })
  await ops.stage(dir, ['a.txt'])
  write(dir, { 'a.txt': 'staged and more\n' })
  await ops.discard(dir, 'a.txt')
  expect(read(dir, 'a.txt')).toBe('staged\n')
  for (const outside of ['../outside', '/etc/passwd', 'C:\\x', 'a/../../b', '']) await expect(ops.stage(dir, [outside])).rejects.toThrow(/outside the worktree/)
  await expect(ops.discard(dir, '../outside')).rejects.toThrow(/outside the worktree/)
})

it('never deletes a repository in an untracked folder', async () => {
  const dir = repo()
  write(dir, { 'vendor/x.txt': 'x\n', 'vendor/lib/y': '' })
  sh(path.join(dir, 'vendor/lib'), 'init', '-q')
  await expect(ops.discard(dir, 'vendor/lib/')).rejects.toThrow(/separate Git repository/)
  await ops.discard(dir, 'vendor/')
  expect([fs.existsSync(path.join(dir, 'vendor/lib/.git')), fs.existsSync(path.join(dir, 'vendor/x.txt'))]).toEqual([true, false])
})

it('takes commands on one checkout in turn', async () => {
  const dir = repo()
  const names = Array.from({ length: 12 }, (_, i) => `f${i}.txt`)
  write(dir, Object.fromEntries(names.map((n) => [n, n])))
  await Promise.all(names.map((n) => ops.stage(dir, [n])))
  expect(await codes(dir)).toHaveLength(12)
  expect((await codes(dir)).every((c) => c.startsWith('A '))).toBe(true)
})

it('works where the user acts, trusted or not', async () => {
  const dir = repo()
  workspace_trust.setTrusted(dir, false)
  write(dir, { 'a.txt': 'x\n' })
  await ops.stage(dir, ['a.txt'])
  await expect(ops.run(dir, ['commit', '-m', 'x'])).rejects.toSatisfy(git.isNotTrusted)
  expect(sh(dir, 'status', '--short')).toBe('M  a.txt')
})

it('moves between branches and commits, and waits in conflicts', async () => {
  const dir = repo()
  sh(dir, 'switch', '-q', '-c', 'feature/x')
  const feature = commit(dir, 'feature change', { 'a.txt': 'feature\n' })
  await ops.switchBranch(dir, 'main')
  await expect(ops.switchBranch(dir, 'nope')).rejects.toThrow('no branch named nope')
  commit(dir, 'main moves', { 'b.txt': 'b\n' })
  await ops.cherryPick(dir, feature)
  expect(read(dir, 'a.txt')).toBe('feature\n')
  await ops.revert(dir, 'HEAD')
  expect(read(dir, 'a.txt')).toBe('a\n')

  commit(dir, 'main change', { 'a.txt': 'main side\n' })
  await expect(ops.cherryPick(dir, feature)).rejects.toThrow(/could not apply/)
  await expect(ops.wentThrough(dir, () => ops.cherryPick(dir, feature))).rejects.toThrow('finish or give up')
  await ops.abortOperation(dir, 'cherry_pick')
  await expect(ops.wentThrough(dir, () => ops.cherryPick(dir, 'nope'))).rejects.toThrow()
  expect(await ops.wentThrough(dir, () => ops.cherryPick(dir, feature))).toBe(false)
  expect(ops.operation(dir)).toBe('cherry_pick')
  expect((await git.status(dir)).map((c) => ops.conflictLabel(c.code))).toEqual(['Both modified'])
  await ops.abortOperation(dir, 'cherry_pick')
  expect(ops.operation(dir)).toBeNull()

  await expect(ops.run(dir, ['merge', '--no-ff', 'feature/x'])).rejects.toThrow()
  expect(ops.operation(path.join(dir, 'sub'))).toBe('merge')
  write(dir, { 'a.txt': 'resolved\n' })
  await ops.stage(dir, ['a.txt'])
  await ops.continueOperation(dir, 'merge')
  expect(ops.operation(dir)).toBeNull()
  expect(sh(dir, 'rev-list', '--parents', '-n1', 'HEAD').split(' ')).toHaveLength(3)

  await ops.checkout(dir, feature)
  expect(await git.currentBranch(dir)).toBe('HEAD')
  await ops.checkout(dir, 'main')
  expect(await git.currentBranch(dir)).toBe('main')
  await expect(ops.checkout(dir, '--force')).rejects.toThrow('invalid revision')
})

it('goes on with a rewritten history', async () => {
  const [origin, dir] = [tempDir(), repo()]
  sh(origin, 'init', '-q', '--bare', '-b', 'main')
  sh(dir, 'remote', 'add', 'origin', origin)
  expect(await ops.headPushed(dir)).toBe(false)
  commit(dir, 'add b', { 'b.txt': 'b\n' })
  sh(dir, 'push', '-q', '-u', 'origin', 'main')
  expect(await ops.headPushed(dir)).toBe(true)
  expect(await ops.headMessage(dir)).toBe('add b')
  expect(await ops.behindPatchEquivalent(dir)).toBe(false)
  sh(dir, 'commit', '-q', '--amend', '-m', 'add b (reworded)')
  expect(await ops.headPushed(dir)).toBe(false)
  expect(await git.checkoutState(dir)).toMatchObject({ ahead: 1, behind: 1 })
  expect(await ops.behindPatchEquivalent(dir)).toBe(true)
  // Somebody's commit was fetched since: it is not a copy, so it is not pushed over.
  const [mine, copy] = [sh(dir, 'rev-parse', 'HEAD'), sh(dir, 'rev-parse', 'origin/main')]
  const theirs = sh(dir, 'commit-tree', '-p', copy, '-m', 'theirs', `${copy}^{tree}`)
  sh(dir, 'push', '-q', 'origin', `${theirs}:refs/heads/main`)
  await expect(ops.forcePushWithLease(dir)).rejects.toThrow('commits that this one does not have')
  expect(sh(origin, 'rev-parse', 'main')).toBe(theirs)
  sh(dir, 'push', '-q', '-f', 'origin', `${copy}:refs/heads/main`)
  await ops.forcePushWithLease(dir)
  expect(sh(origin, 'rev-parse', 'main')).toBe(mine)
  expect(await git.checkoutState(dir)).toMatchObject({ ahead: 0, behind: 0 })
  sh(dir, 'branch', '-q', 'other')
  sh(dir, 'push', '-q', 'origin', 'other:there')
  await ops.switchBranch(dir, 'origin/there')
  expect(await git.checkoutState(dir)).toMatchObject({ branch: 'there', upstream: 'origin/there' })

  write(dir, { 'tests/t.rs': '1\n2\n' })
  const totals = await ops.lineTotals(dir, sh(dir, 'rev-list', '--max-parents=0', 'HEAD'))
  expect(totals).toMatchObject({ total: { added: 3, removed: 0 }, tests: { added: 2, removed: 0 } })
  expect((await git.showBytes(dir, 'HEAD', 'b.txt'))?.toString()).toBe('b\n')
  expect(await git.showBytes(dir, 'HEAD', 'none')).toBeNull()
})

it('tells what waits by the files git keeps', () => {
  const dir = tempDir()
  write(dir, { '.git/HEAD': 'ref: refs/heads/main\n', '.git/rebase-apply/x': '' })
  expect(ops.operation(dir)).toBe('rebase')
  write(dir, { '.git/rebase-apply/applying': '', '.git/CHERRY_PICK_HEAD': '' })
  expect(ops.operation(dir)).toBeNull()
  fs.rmSync(path.join(dir, '.git/rebase-apply'), { recursive: true })
  expect(ops.operation(dir)).toBe('cherry_pick')
  expect(ops.Operation.skipCommand('cherry_pick')).toBe('git cherry-pick --skip')
  expect(ops.Operation.skipCommand('merge')).toBeNull()
})

describe('names', () => {
  it.each([
    ['Cargo.lock', 'web/package-lock.json', 'dist/app.js', 'src/__generated__/x.ts', 'api/service.pb.go', 'model.g.dart', 'app.min.js', 'x.snap', 'node_modules/a/b.js', 'x_gen.go', 'api/x_pb2.py', 'a.designer.cs']
  ])('of generated files', (...files) => {
    for (const file of files) expect(ops.isGeneratedPath(file), file).toBe(true)
  })
  it('of tests and other files', () => {
    for (const file of ['tests/e2e.rs', 'src/chip.test.tsx', 'handler_test.go', 'pkg/test_client.py', 'conftest.py', 'UserTest.java', 'a/__mocks__/x.js', 'lib/thing-specs.ts', 'a/x.spec.js']) {
      expect([ops.isTestPath(file), ops.isGeneratedPath(file)], file).toEqual([true, false])
    }
    for (const file of ['src/lib.rs', 'build/main.c', 'specs/feature.md', 'Contest.java', 'gen.go']) expect([ops.isTestPath(file), ops.isGeneratedPath(file)], file).toEqual([false, false])
  })
  it('of conflicts and groups', () => {
    const of = (code: string) => [ops.isConflict(code), ops.inIndex({ code, path: 'x', old_path: null }), ops.inWorktree({ code, path: 'x', old_path: null })]
    expect(['M ', 'MM', ' M', '??', 'UU', 'AA'].map(of)).toEqual([[false, true, false], [false, true, true], [false, false, true], [false, false, true], [true, false, false], [true, false, false]])
  })
  it('tell the line that matters', () => {
    expect(ops.tellingLine('hint: x\nerror: failed to push\nmore')).toBe('error: failed to push')
    expect(ops.tellingLine('\n  something odd\n')).toBe('something odd')
  })
})
