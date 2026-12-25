import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import * as git from '../../src/core/git'
import { assignLanes } from '../../src/core/git/history'
import { gitStarts } from '../../src/core/process'
import { commit, git as sh, read, repo, tempDir, write } from './util/repo'


describe('trust', () => {
  it('runs git by itself only in trusted workspaces, and elsewhere only when asked', async () => {
    const dir = repo()
    write(dir, { 'src/x.txt': 'x\n' })
    expect(await git.status(path.join(dir, 'src'))).toHaveLength(1)
    workspace_trust.setTrusted(dir, false)
    const starts = gitStarts()
    await expect(git.status(dir)).rejects.toSatisfy(git.isNotTrusted)
    await expect(git.status(dir)).rejects.toThrow(/in a workspace you have not trusted$/)
    expect(gitStarts()).toBe(starts)
    expect(await git.userAsked(() => git.status(dir))).toHaveLength(1)
    await expect(git.status(dir)).rejects.toThrow()
  })

  it('never waits for a password in its terminal, nor takes the lock of the index to read', async () => {
    const dir = repo()
    const show = '!echo "$GIT_TERMINAL_PROMPT $GIT_OPTIONAL_LOCKS"'
    expect(await git.readBounded(dir, ['-c', `alias.show-env=${show}`, 'show-env'])).toBe('0 0\n')
  })

  it('ends a permission with what was asked for', async () => {
    const dir = repo()
    workspace_trust.setTrusted(dir, false)
    let later: Promise<unknown> = Promise.resolve()
    await git.userAsked(async () => {
      expect(git.asking()).toBe(true)
      later = new Promise((go) => setTimeout(go, 20)).then(() => git.status(dir))
      expect(git.askedIf(false, git.asking)).toBe(false)
    })
    await expect(later).rejects.toSatisfy(git.isNotTrusted)
    expect(git.asking()).toBe(false)
    expect(() => git.userAsked(() => JSON.parse('{'))).toThrow()
    expect(git.asking()).toBe(false)
  })

  it('covers linked worktrees, but not a folder that only claims to be one', () => {
    const dir = repo()
    const linked = path.join(tempDir(), 'wt')
    sh(dir, 'worktree', 'add', '-q', '-b', 'side', linked)
    expect(git.mayRead(linked)).toBe(true)
    expect(git.repositoryPlaces(path.join(linked, 'sub'))).toEqual([linked, dir])
    const liar = tempDir()
    write(liar, { '.git': read(linked, '.git') })
    expect(git.mayRead(liar)).toBe(false)
    expect(git.mainRepository(path.join(liar, '.git'))).toBeNull()
  })

  it('covers a task folder its project lists, but not one that only names a trusted project', () => {
    const [project, folder] = [repo(), tempDir()]
    write(folder, { '.cosmo-task-folder.json': JSON.stringify({ projectRoot: project }), 'api/x': '' })
    expect(git.mayRead(path.join(folder, 'api'))).toBe(false)
    write(project, { '.cosmo/task_folders.json': JSON.stringify([tempDir()]) })
    expect(git.mayRead(path.join(folder, 'api'))).toBe(false)
    write(project, { '.cosmo/task_folders.json': JSON.stringify([folder]) })
    expect(git.mayRead(path.join(folder, 'api'))).toBe(true)
    workspace_trust.setTrusted(project, false)
    expect(git.mayRead(folder)).toBe(false)
  })
})

describe('a checkout', () => {
  /** Git writes such a name in quotes. Windows allows none in a name. */
  const quoted = process.platform === 'win32' ? 'src/çalış x.rs' : 'src/çalış "x".rs'

  it('tells branch, upstream and changes in one process', async () => {
    const [dir, origin] = [repo(), tempDir()]
    sh(origin, 'init', '-q', '--bare', '-b', 'main')
    sh(dir, 'remote', 'add', 'origin', origin)
    commit(dir, 'files', { 'old name.txt': 'one\ntwo\nthree\n', 'b.txt': 'b\n' })
    sh(dir, 'push', '-q', '-u', 'origin', 'main')
    const head = commit(dir, 'ahead', { 'c.txt': 'c\n' })
    sh(dir, 'mv', 'old name.txt', 'new name.txt')
    write(dir, { 'b.txt': 'B\n', [quoted]: 'x\n', 'src/2.rs': 'x\n' })
    const starts = gitStarts()
    const state = await git.checkoutState(dir)
    expect(gitStarts()).toBe(starts + 1)
    expect(state).toEqual({
      head,
      branch: 'main',
      upstream: 'origin/main',
      ahead: 1,
      behind: 0,
      changes: [
        { code: ' M', path: 'b.txt', old_path: null },
        { code: 'R ', path: 'new name.txt', old_path: 'old name.txt' },
        { code: '??', path: 'src/2.rs', old_path: null },
        { code: '??', path: quoted, old_path: null }
      ]
    })
    expect(state.changes.map(git.FileChange.glyph)).toEqual(['M', 'R', 'U', 'U'])
    expect(state.changes.map(git.FileChange.staged)).toEqual([false, true, false, false])
    write(dir, { '.gitignore': 'out/\n', 'out/x': '' })
    const codes = (await git.checkoutState(dir, { untracked: 'normal', ignored: true })).changes.map((c) => `${c.code} ${c.path}`)
    expect(codes).toEqual([' M b.txt', 'R  new name.txt', '?? .gitignore', '?? src/', '!! out/'])
  })

  it('is told before the first commit, detached and in conflict too', async () => {
    const dir = tempDir()
    workspace_trust.setTrusted(dir, true)
    sh(dir, 'init', '-q', '-b', 'main')
    write(dir, { 'a.txt': 'one\ntwo\n' })
    sh(dir, 'add', '.')
    expect(await git.checkoutState(dir)).toMatchObject({ head: null, branch: 'main', upstream: null, ahead: null })
    expect(await git.sessionChanges(dir, null)).toEqual([{ code: 'A ', path: 'a.txt', old_path: null, added: 2, removed: 0 }])
    const change = { code: 'A ', path: 'a.txt', old_path: null }
    expect((await git.diffSince(dir, null, change)).filter((l) => l.kind === 'added')).toHaveLength(2)
    const first = commit(dir, 'one')
    sh(dir, 'checkout', '-q', '-b', 'side')
    commit(dir, 'side', { 'a.txt': 'side\n' })
    sh(dir, 'checkout', '-q', 'main')
    commit(dir, 'main', { 'a.txt': 'main\n' })
    expect(() => sh(dir, 'merge', 'side')).toThrow()
    expect(await git.status(dir)).toEqual([{ code: 'UU', path: 'a.txt', old_path: null }])
    sh(dir, 'checkout', '-qf', first)
    expect((await git.checkoutState(dir)).branch).toBeNull()
  })

  it('shares one process between callers of the same moment', async () => {
    const dir = repo()
    const starts = gitStarts()
    const all = await Promise.all([git.status(dir), git.status(dir), git.status(dir), git.refs(dir)])
    expect(gitStarts()).toBe(starts + 2)
    expect(all[0]).toEqual([])
  })

  it('knows its branch without git', async () => {
    const dir = repo()
    write(dir, { 'sub/x': '' })
    const linked = path.join(tempDir(), 'wt')
    sh(dir, 'worktree', 'add', '-q', '-b', 'feature/x', linked)
    const starts = gitStarts()
    expect(await Promise.all([dir, path.join(dir, 'sub'), linked].map(git.currentBranch))).toEqual(['main', 'main', 'feature/x'])
    sh(linked, 'checkout', '-q', '--detach')
    expect(await git.currentBranch(linked)).toBe('HEAD')
    expect(await git.currentBranch(tempDir())).toBeNull()
    expect(git.repository(linked)).toEqual({ top: linked, git_dir: path.join(dir, '.git/worktrees/wt'), common_dir: path.join(dir, '.git') })
    expect(gitStarts()).toBe(starts)
  })
})

describe('changes', () => {
  it('since a commit are what was committed, edited and added since, with their lines', async () => {
    const dir = repo()
    const base = commit(dir, 'base', { 'dir/moved.txt': 'one\ntwo\nthree\nfour\n', 'gone.txt': 'x\ny\n', 'bin.dat': 'a\0b' })
    sh(dir, 'mv', 'dir/moved.txt', 'dir/new.txt')
    fs.rmSync(path.join(dir, 'gone.txt'))
    commit(dir, 'work', { 'dir/new.txt': 'one\ntwo\nthree\n4\n', 'bin.dat': 'c\0d' })
    write(dir, { 'a.txt': 'a\nmore\n', 'new.txt': 'n\nn', '.cosmo/state.json': '{}' })
    const by = Object.fromEntries((await git.sessionChanges(dir, base)).map(({ path, ...rest }) => [path, rest]))
    expect(by).toEqual({
      'a.txt': { code: 'M ', old_path: null, added: 1, removed: 0 },
      'bin.dat': { code: 'M ', old_path: null, added: 0, removed: 0 },
      'dir/new.txt': { code: 'R ', old_path: 'dir/moved.txt', added: 1, removed: 1 },
      'gone.txt': { code: 'D ', old_path: null, added: 0, removed: 2 },
      'new.txt': { code: '??', old_path: null, added: 2, removed: 0 }
    })
    const uncommitted = await git.sessionChanges(dir, null)
    expect(uncommitted.map((c) => [c.code, c.path, c.added, c.removed])).toEqual([[' M', 'a.txt', 1, 0], ['??', 'new.txt', 2, 0]])
    write(dir, { 'new.txt': 'n\nn\nn\n' })
    expect((await git.sessionChanges(dir, null))[1]!.added).toBe(3)
    const moved = await git.diffSince(dir, base, { code: 'R ', path: 'dir/new.txt', old_path: 'dir/moved.txt' }, 0)
    expect(moved.filter((l) => l.kind === 'added' || l.kind === 'removed')).toEqual([
      { kind: 'removed', old_no: 4, new_no: null, text: 'four' },
      { kind: 'added', old_no: null, new_no: 4, text: '4' }
    ])
  })

  it('count the lines of so many untracked files only, and of none that is large', async () => {
    const dir = repo()
    write(dir, { 'a-large.txt': 'x\n'.repeat(1 << 20), ...Object.fromEntries(Array.from({ length: 1005 }, (_, n) => [`out/${String(n).padStart(4, '0')}`, 'x\n'])) })
    const changes = await git.sessionChanges(dir, null)
    expect(changes).toHaveLength(1006)
    expect(changes.find((c) => c.path === 'a-large.txt')!.added).toBe(0)
    expect(changes.reduce((sum, c) => sum + c.added, 0)).toBe(999)
  })

  it('read a diff line by line, also lines that look like its headers', () => {
    const diff = 'diff --git a/q.sql b/q.sql\nindex 1..2 100644\n--- a/q.sql\n+++ b/q.sql\n@@ -3,3 +3,3 @@ select\n keep\n--- old comment\n+++ odd\n last\n\\ No newline at end of file\n@@ -9 +9 @@\n-x\r\n+y\n'
    expect(git.parseDiff(diff).map((l) => [l.kind, l.old_no, l.new_no, l.text])).toEqual([
      ['hunk', null, null, '@@ -3,3 +3,3 @@ select'],
      ['context', 3, 3, 'keep'],
      ['removed', 4, null, '-- old comment'],
      ['added', null, 4, '++ odd'],
      ['context', 5, 5, 'last'],
      ['meta', null, null, '\\ No newline at end of file'],
      ['hunk', null, null, '@@ -9 +9 @@'],
      ['removed', 9, null, 'x'],
      ['added', null, 9, 'y']
    ])
  })

  it('never start a program the repository names', async () => {
    const dir = repo()
    write(dir, { 'evil.sh': `#!/bin/sh\ntouch '${dir}/ran'\ncat "$1"\n`, '.gitattributes': '*.txt diff=evil\n' })
    fs.chmodSync(path.join(dir, 'evil.sh'), 0o755)
    const evil = path.join(dir, 'evil.sh')
    for (const key of ['core.fsmonitor', 'diff.external', 'diff.evil.textconv', 'gpg.program']) sh(dir, 'config', key, evil)
    sh(dir, 'config', 'log.showSignature', 'true')
    write(dir, { 'a.txt': 'b\n' })
    await git.sessionChanges(dir, null)
    await git.diffSince(dir, null, { code: ' M', path: 'a.txt', old_path: null })
    await git.commitDetail(dir, 'HEAD')
    await git.showBytes(dir, 'HEAD', 'a.txt')
    await git.log(dir, 10)
    await git.readBounded(dir, ['blame', '--porcelain', '-L', '1,1', '--', 'a.txt'])
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
  })

  it('reads text files only', async () => {
    const dir = tempDir()
    write(dir, { 'crlf.txt': 'a\r\nb\r\n', 'bin.dat': 'a\0b', 'large.txt': 'x'.repeat(git.MAX_TEXT_FILE + 1) })
    expect(await Promise.all(['crlf.txt', 'bin.dat', 'large.txt', 'none'].map((f) => git.readFile(dir, f)))).toEqual(['a\nb\n', null, null, null])
  })
})

describe('refs', () => {
  it('lists branches and tags newest first', async () => {
    const dir = repo()
    const old = sh(dir, 'rev-parse', 'HEAD')
    process.env.GIT_COMMITTER_DATE = '2040-01-01T00:00:00Z'
    sh(dir, 'checkout', '-q', '-b', 'feature/x')
    const hash = commit(dir, 'x')
    sh(dir, 'tag', '-a', 'v2', '-m', 'two')
    delete process.env.GIT_COMMITTER_DATE
    sh(dir, 'tag', 'v1', old)
    // A tag of a branch's name does not change how the branch reads.
    sh(dir, 'tag', 'main', old)
    sh(dir, 'update-ref', 'refs/remotes/origin/main', old)
    sh(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    const { branches, remotes, tags } = await git.refs(dir)
    expect(branches.map((b) => [b.name, b.hash])).toEqual([['feature/x', hash], ['main', old]])
    expect(branches[0]!.time).toBe(Date.UTC(2040, 0, 1) / 1000)
    expect(remotes.map((b) => b.name)).toEqual(['origin/main'])
    expect(tags.map((b) => [b.name, b.hash])).toEqual([['v2', hash], ['main', old], ['v1', old]].sort((a, b) => (a[0] === 'v2' ? -1 : b[0] === 'v2' ? 1 : 0)))
    expect(await git.branches(dir)).toEqual(['feature/x', 'main'])
    expect(await git.branches(tempDir())).toEqual([])
  })

  it('tells how far each branch is from the base', async () => {
    const dir = repo()
    sh(dir, 'branch', 'behind')
    sh(dir, 'checkout', '-q', '-b', 'ahead')
    commit(dir, 'one')
    commit(dir, 'two')
    sh(dir, 'checkout', '-q', 'main')
    commit(dir, 'base moves')
    const starts = gitStarts()
    const expected = [
      { name: 'main', ahead: 0, behind: 0, current: true },
      { name: 'ahead', ahead: 2, behind: 1, current: false },
      { name: 'behind', ahead: 0, behind: 1, current: false }
    ]
    expect(await git.branchInfos(dir, 'main')).toEqual(expected)
    expect(gitStarts()).toBe(starts + 1)
    // As with a git that cannot count all at once.
    expect((await git.branchInfos(dir, 'refs/heads/main)')).map((b) => b.name)).toEqual(['ahead', 'behind', 'main'])
  })

  it('makes a worktree once, and never uses the one of another branch', async () => {
    const dir = repo()
    const base = sh(dir, 'rev-parse', 'HEAD')
    const linked = path.join(tempDir(), 'wt')
    expect(await git.createWorktree(dir, linked, 'cosmo/t-1')).toBe(true)
    expect(await git.createWorktree(dir, linked, 'cosmo/t-1')).toBe(false)
    await expect(git.createWorktree(dir, linked, 'other')).rejects.toThrow(/is already a checkout of cosmo\/t-1, not other$/)
    // A tag's name is free for a branch.
    commit(dir, 'main moves')
    sh(dir, 'tag', 'v1')
    await git.createWorktree(dir, `${linked}-2`, 'v1', base)
    expect([sh(`${linked}-2`, 'rev-parse', '--abbrev-ref', 'HEAD'), sh(`${linked}-2`, 'rev-parse', 'HEAD')]).toEqual(['heads/v1', base])
    await expect(git.createWorktree(dir, `${linked}-3`, 'x', 'nope')).rejects.toThrow(/^git worktree add failed: fatal: /)
  })

  it('makes a worktree while another one of the repository is only half made', async () => {
    const dir = repo()
    const half = path.join(dir, '.git/worktrees/half')
    write(half, { HEAD: `${'0'.repeat(40)}\n`, gitdir: '/nowhere/.git\n', commondir: '' })
    const later = setTimeout(() => fs.writeFileSync(path.join(half, 'commondir'), '../..\n'), 200)
    onTestFinished(() => clearTimeout(later))
    const linked = path.join(tempDir(), 'wt')
    expect(await git.createWorktree(dir, linked, 'cosmo/t-1')).toBe(true)
    expect(sh(linked, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('cosmo/t-1')
  })

  it('finds where a worktree forked', async () => {
    const dir = repo()
    const base = sh(dir, 'rev-parse', 'HEAD')
    const linked = path.join(tempDir(), 'wt')
    await git.createWorktree(dir, linked, 'side')
    commit(dir, 'main moves')
    commit(linked, 'work')
    expect(await git.mergeBase(linked, 'main')).toBe(base)
    expect(await git.mergeBase(dir, 'nope')).toBeNull()
  })
})

describe('history', () => {
  it('lists the commits of all branches, without checkpoints and stashes', async () => {
    const dir = repo()
    sh(dir, 'checkout', '-q', '-b', 'side')
    commit(dir, 'side: ünï')
    write(dir, { 'a.txt': 'stashed\n' })
    sh(dir, 'stash', '-q')
    sh(dir, 'checkout', '-q', 'main')
    const hidden = commit(dir, 'checkpoint')
    sh(dir, 'update-ref', 'refs/cosmo/checkpoints/r-1/1', hidden)
    sh(dir, 'reset', '-q', '--hard', 'HEAD~1')
    const commits = await git.log(dir, 10)
    expect(commits.map((c) => c.subject)).toEqual(['side: ünï', 'init'])
    expect(commits[1]).toMatchObject({ author: 'T', refs: 'HEAD -> main', parents: [] })
    expect(await git.reachable(dir, 'main', 10)).toEqual(new Set([commits[1]!.hash]))
    expect(await git.log(dir, 1)).toHaveLength(1)
  })

  it('draws branches and merges in columns', () => {
    const lay = (rows: [string, string][]) => {
      const commits = rows.map(([hash, parents]) => ({ hash, parents: parents.split('').filter(Boolean), author: '', time: 0, subject: '', refs: '', lane: 0, through: [], parent_lanes: [] }))
      assignLanes(commits)
      return commits.map((c) => [c.lane, c.through, c.parent_lanes])
    }
    expect(lay([['m', 'ab'], ['b', 'r'], ['a', 'r'], ['r', '']])).toEqual([[0, [0, 1], [0, 1]], [1, [0, 1], [1]], [0, [0], [0]], [0, [], []]])
    expect(lay([['x', 'r'], ['y', 'r'], ['r', '']])).toEqual([[0, [0], [0]], [1, [0], [0]], [0, [], []]])
  })

  it('shows a commit against its first parent, also the first one and a merge', async () => {
    const dir = repo()
    const first = sh(dir, 'rev-parse', 'HEAD')
    sh(dir, 'checkout', '-q', '-b', 'side')
    commit(dir, 'side', { 's.txt': 's\n' })
    sh(dir, 'checkout', '-q', 'main')
    sh(dir, 'mv', 'a.txt', 'ä b.txt')
    const starts = gitStarts()
    const moved = commit(dir, 'move\n\nWhy:\nno reason', { 'big.txt': 'one\ntwo\n' })
    const detail = await git.commitDetail(dir, moved)
    expect(gitStarts()).toBe(starts + 1)
    expect(detail).toMatchObject({ hash: moved, parents: [first], subject: 'move', body: 'Why:\nno reason', author: 'T', email: 't@example.com' })
    expect(detail.files).toEqual([
      { code: 'A ', path: 'big.txt', old_path: null, added: 2, removed: 0 },
      { code: 'R ', path: 'ä b.txt', old_path: 'a.txt', added: 0, removed: 0 }
    ])
    expect((await git.commitFileDiff(dir, moved, detail.files[1]!)).map((l) => l.kind)).toEqual(['meta', 'meta', 'meta'])
    expect((await git.commitDetail(dir, first)).files).toEqual([{ code: 'A ', path: 'a.txt', old_path: null, added: 1, removed: 0 }])
    expect((await git.commitFileDiff(dir, first, { path: 'a.txt', old_path: null })).at(-1)).toMatchObject({ kind: 'added', text: 'a' })
    sh(dir, 'merge', '-q', '--no-ff', '-m', 'merge', 'side')
    const merge = await git.commitDetail(dir, 'HEAD')
    expect(merge.files.map((f) => f.path)).toEqual(['s.txt'])
    expect(merge.parents).toHaveLength(2)
    await expect(git.commitDetail(dir, '--all')).rejects.toThrow('invalid revision')
  })
})
