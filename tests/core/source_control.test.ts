import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, git, repo, tempDir, write } from './util/repo'
import { workspace_trust } from '../../src/core/config'
import { gitStarts } from '../../src/core/process'
import * as sc from '../../src/core/source_control'
import { truncateDiff } from '../../src/core/source_control/drafts'
import { titleFromBranch } from '../../src/core/source_control/seed'

function withOrigin(): { root: string; origin: string; worktree: string } {
  const [root, origin] = [repo(), tempDir()]
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  git(root, 'remote', 'add', 'origin', origin)
  git(root, 'push', '-q', '-u', 'origin', 'main')
  const worktree = path.join(tempDir(), 'wt')
  git(root, 'worktree', 'add', '-q', '--no-track', '-b', 'cosmo/feature', worktree, 'origin/main')
  return { root, origin, worktree }
}

const state = (changes: number, upstream: [ahead: number, behind: number] | null, more: Partial<sc.BranchState> = {}): sc.BranchState => ({
  branch: 'cosmo/x', changes, staged: changes, conflicts: 0, operation: null, force_lease: false,
  upstream: upstream && { name: 'origin/cosmo/x', ahead: upstream[0], behind: upstream[1] },
  remote: 'origin', base: 'origin/main', ahead_of_base: 1, ...more
})

describe('the next step', () => {
  it('commits, brings the branch to its remote, then opens the pull request', () => {
    const next = (s: sc.BranchState, pr: sc.PrKnown = 'none', message = false): [string, boolean, string] => {
      const { kind, enabled, reason } = sc.primary(s, message, false, pr)
      return [kind, enabled, reason]
    }
    expect(next(state(2, null), 'none', true)).toEqual(['commit', true, 'sc.why_commit'])
    expect(next(state(2, null))).toEqual(['commit', false, 'sc.why_message'])
    expect(next(state(2, null, { staged: 0 }), 'none', true)).toEqual(['stage', true, 'sc.why_stage'])
    expect(next(state(2, null, { conflicts: 1 }), 'none', true)).toEqual(['commit', false, 'sc.why_conflicts'])
    expect(sc.primary(state(0, null), false, true, 'none').reason).toBe('sc.why_busy')
    expect(next(state(0, null))).toEqual(['publish', true, 'sc.why_publish'])
    expect(next(state(0, null), 'loading')).toEqual(['commit', false, 'sc.why_checking'])
    expect(next(state(0, null), 'merged')).toEqual(['commit', false, 'sc.why_merged'])
    expect(next(state(0, null, { branch: null }))).toEqual(['commit', false, 'sc.why_detached'])
    expect(next(state(0, null, { remote: null }))).toEqual(['commit', false, 'sc.why_no_remote'])
    expect(next(state(0, [0, 2]))).toEqual(['pull', true, 'sc.why_pull'])
    expect(next(state(0, [1, 2]))).toEqual(['sync', true, 'sc.why_sync'])
    expect(next(state(0, [0, 0]))).toEqual(['create_pr', true, 'sc.why_create_pr'])
    expect(next(state(0, [0, 0]), 'open')).toEqual(['commit', false, 'sc.why_clean'])
    expect(next(state(0, [0, 0]), 'unavailable')).toEqual(['commit', false, 'sc.why_clean'])
    expect(sc.primary(state(0, [3, 0]), false, false, 'open')).toMatchObject({ kind: 'push', ahead: 3 })
    expect(sc.primary(state(0, [1, 2], { force_lease: true }), false, false, 'open')).toMatchObject({ kind: 'force_push', ahead: 1, behind: 2 })
    expect(sc.canCreatePr(state(0, [0, 0], { branch: 'main' }), 'none')).toBe(false)
    expect(['OPEN', 'Merged', 'closed', 'draft'].map(sc.PrKnown.ofState)).toEqual(['open', 'merged', 'closed', 'open'])
  })

  it('prepares a branch for its pull request', () => {
    const steps = (commit: boolean, publish: boolean, push: boolean): sc.Prepare => ({ commit, publish, push })
    expect(sc.createPrIntent(state(1, null), true, 'none')).toEqual(steps(true, true, false))
    expect(sc.createPrIntent(state(1, null), false, 'none')).toBeNull()
    expect(sc.createPrIntent(state(0, [2, 0]), false, 'none')).toEqual(steps(false, false, true))
    expect(sc.createPrIntent(state(0, [2, 1]), false, 'none')).toBeNull()
    expect(sc.createPrIntent(state(0, [0, 0]), false, 'none')).toBeNull()
    expect(sc.createPrIntent(state(0, [2, 0]), false, 'open')).toBeNull()
    expect(sc.createPrIntent(state(0, null, { ahead_of_base: 0 }), false, 'none')).toBeNull()
    expect(sc.createPrIntent(state(1, null, { conflicts: 1 }), true, 'none')).toBeNull()
  })
})

describe('a branch', () => {
  it('goes from the first change to a pull request', async () => {
    const { root, origin, worktree } = withOrigin()
    const look = (): Promise<sc.BranchState> => sc.branchState(worktree, root)
    expect(await look()).toEqual(state(0, null, { branch: 'cosmo/feature', ahead_of_base: 0 }))
    write(worktree, { 'b.txt': 'b\n', '.cosmo/state.json': '{}' })
    let s = await look()
    expect([s.changes, s.staged]).toEqual([1, 0])
    await sc.runAction(worktree, s, 'stage', '')
    expect((await look()).staged).toBe(1)
    await expect(sc.runAction(worktree, s, 'commit', ' ')).rejects.toThrow('enter a commit message')
    await sc.runAction(worktree, s, 'commit', 'Add b')
    expect(git(worktree, 'show', '--name-only', '--format=%s')).toBe('Add b\n\nb.txt')
    s = await look()
    expect([s.changes, s.ahead_of_base, s.upstream]).toEqual([0, 1, null])
    await sc.prepare(worktree, s, sc.createPrIntent(s, false, 'none')!, '')
    expect((await look()).upstream).toEqual({ name: 'origin/cosmo/feature', ahead: 0, behind: 0 })

    write(worktree, { 'b.txt': 'b2\n' })
    await sc.commitAll(worktree, 'Change b')
    await sc.push(worktree)
    // Someone else pushes to it.
    const other = path.join(tempDir(), 'other')
    git(root, 'clone', '-q', '-b', 'cosmo/feature', origin, other)
    commit(other, 'c', { 'c.txt': 'c\n' })
    git(other, 'push', '-q')
    await sc.fetch(worktree)
    s = await look()
    expect(sc.primary(s, false, false, 'open').kind).toBe('pull')
    await sc.runAction(worktree, s, 'pull', '')
    expect(fs.existsSync(path.join(worktree, 'c.txt'))).toBe(true)
    // Both moved.
    commit(other, 'd', { 'd.txt': 'd\n' })
    git(other, 'push', '-q')
    commit(worktree, 'e', { 'e.txt': 'e\n' })
    await sc.fetch(worktree)
    git(worktree, 'config', 'pull.rebase', 'false')
    s = await look()
    expect(sc.primary(s, false, false, 'open').kind).toBe('sync')
    await sc.runAction(worktree, s, 'sync', '')
    expect((await look()).upstream).toMatchObject({ ahead: 0, behind: 0 })
    const commits = await sc.commitsSince(worktree, 'origin/main')
    expect(commits.map((c) => c.subject).slice(0, 3)).toEqual(['Add b', 'Change b', 'c'])
    await expect(sc.runAction(worktree, { ...s, remote: null }, 'publish', '')).rejects.toThrow('no branch or remote to publish to')
  })

  it('that was rewritten is pushed over its old copy only', async () => {
    const { root, origin, worktree } = withOrigin()
    commit(worktree, 'Add b', { 'b.txt': 'b\n' })
    git(worktree, 'push', '-q', '-u', 'origin', 'cosmo/feature')
    await sc.amend(worktree, 'Add b, reworded')
    const s = await sc.branchState(worktree, root)
    expect([s.force_lease, s.upstream?.ahead, s.upstream?.behind]).toEqual([true, 1, 1])
    await expect(sc.push(worktree)).rejects.toThrow(/rejected|non-fast-forward/)
    await sc.runAction(worktree, s, 'force_push', '')
    expect(git(origin, 'log', '-1', '--format=%s', 'cosmo/feature')).toBe('Add b, reworded')
    await sc.amend(worktree, '')
    expect(git(worktree, 'log', '-1', '--format=%s')).toBe('Add b, reworded')
  })

  // G5
  it('is not "clean" where git fails, and not looked at where it is not trusted', async () => {
    const { root, worktree } = withOrigin()
    fs.writeFileSync(path.join(git(worktree, 'rev-parse', '--git-dir'), 'index'), 'garbage')
    await expect(sc.branchState(worktree, root)).rejects.toThrow()
    workspace_trust.setTrusted(root, false)
    const starts = gitStarts()
    await expect(sc.branchState(root, root)).rejects.toThrow('not trusted')
    expect(gitStarts()).toBe(starts)
  })

  it('with conflicts is not committed with the markers in it', async () => {
    const root = repo()
    git(root, 'checkout', '-q', '-b', 'side')
    commit(root, 'side', { 'a.txt': 'side\n' })
    git(root, 'checkout', '-q', 'main')
    commit(root, 'main', { 'a.txt': 'main\n' })
    expect(() => git(root, 'merge', 'side')).toThrow()
    expect(await sc.branchState(root, root)).toMatchObject({ conflicts: 1, operation: 'merge' })
    await expect(sc.commitAll(root, 'all')).rejects.toThrow('resolve the conflicts first')
  })

  // G3
  it.skipIf(process.platform === 'win32')('is read without starting a program its config names', async () => {
    const { root, worktree } = withOrigin()
    commit(worktree, 'Add b', { 'a.txt': 'a\nb\n' })
    const [ran, tool] = [path.join(tempDir(), 'ran'), path.join(tempDir(), 'tool.sh')]
    fs.writeFileSync(tool, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`, { mode: 0o755 })
    for (const setting of ['core.fsmonitor', 'diff.external', 'diff.conv.textconv']) git(root, 'config', setting, tool)
    fs.writeFileSync(path.join(root, '.git/info/attributes'), '*.txt diff=conv\n')
    write(worktree, { 'a.txt': 'a\nb\nc\n' })
    expect(() => git(worktree, 'diff')).toThrow()
    expect(fs.existsSync(ran)).toBe(true)
    fs.rmSync(ran)
    expect(await sc.branchState(worktree, root)).toMatchObject({ changes: 1, ahead_of_base: 1 })
    expect(await sc.commitsSince(worktree, 'origin/main')).toHaveLength(1)
    expect(await sc.commitMessagePrompt(worktree)).toContain('+c')
    expect(await sc.prFieldsPrompt(worktree, 'origin/main', { base: 'main', title: '', body: '', draft: false })).toContain('Add b')
    expect(fs.existsSync(ran)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('keeps what a hook said when it refuses a commit', async () => {
    const root = repo()
    fs.mkdirSync(path.join(root, '.git/hooks'), { recursive: true })
    fs.writeFileSync(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\necho "src/a.ts:1 error  no-unused-vars" >&2\necho "✖ 1 problem" >&2\nexit 1\n', { mode: 0o755 })
    write(root, { 'b.txt': '' })
    const refused = await sc.commitAll(root, 'x').catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(sc.CommitFailure)
    expect((refused as sc.CommitFailure).output).toContain('no-unused-vars')
    expect((refused as sc.CommitFailure).message).toBe((refused as sc.CommitFailure).summary)
  })
})

describe('the default base', () => {
  it('without a remote is the configured branch, else the present one', async () => {
    const root = repo()
    git(root, 'branch', '-m', 'trunk')
    expect(await sc.defaultBaseRef(root)).toBe('trunk')
    git(root, 'config', 'init.defaultBranch', 'release')
    expect(await sc.defaultBaseRef(root)).toBe('trunk')
    git(root, 'branch', 'release')
    expect(await sc.defaultBaseRef(root)).toBe('release')
    git(root, 'branch', 'main')
    expect(await sc.defaultBaseRef(root)).toBe('main')
  })

  it('is what origin/HEAD names, when that is there', async () => {
    const { root, worktree } = withOrigin()
    expect(await sc.defaultBaseRef(worktree)).toBe('origin/main')
    git(root, 'update-ref', 'refs/remotes/origin/develop', 'main')
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop')
    expect(await sc.defaultBaseRef(root)).toBe('origin/develop')
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone')
    expect(await sc.defaultBaseRef(root)).toBe('origin/main')
    expect(['origin/main', 'refs/remotes/upstream/dev', 'release/1.0', 'refs/heads/x/y', ' upstream/a '].map(sc.normalizeBaseRef)).toEqual(['main', 'dev', 'release/1.0', 'x/y', 'a'])
  })
})

describe('the composer', () => {
  it('starts from the commits and the template', async () => {
    expect(titleFromBranch('cosmo/fix-login_bug')).toBe('Fix login bug')
    expect(sc.seed('cosmo/x', [{ subject: 'Fix login', body: 'Because.' }])).toEqual(['Fix login', 'Because.'])
    expect(sc.seed('cosmo/add-dark-theme', [{ subject: 'A', body: '' }, { subject: 'B', body: '' }])).toEqual(['Add dark theme', '- A\n- B'])
    expect(sc.seed('cosmo/x', [])).toEqual(['X', ''])
    const dir = tempDir()
    expect(await sc.prTemplate(dir)).toBeNull()
    write(dir, { '.github/pull_request_template.md': '## Why\n' })
    expect(await sc.prTemplate(dir)).toBe('## Why\n')
  })

  it('reads commits with bodies of several lines', async () => {
    const root = repo()
    const base = git(root, 'rev-parse', 'HEAD')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'One', '-m', 'Line 1\nLine 2')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'Two')
    expect(await sc.commitsSince(root, base)).toEqual([{ subject: 'One', body: 'Line 1\nLine 2' }, { subject: 'Two', body: '' }])
  })

  it('asks for a message from what Commit would commit', async () => {
    const root = repo()
    write(root, { 'a.txt': 'a\nnot staged\n', 'new.txt': 'hello\n', '.cosmo/state.json': 'secret' })
    const all = await sc.commitMessagePrompt(root)
    for (const part of ['Branch: main', '+not staged', 'New files:\nnew.txt', '+++ b/new.txt\n+hello\n', ' a.txt | 1 +']) expect(all).toContain(part)
    expect(all).not.toContain('secret')
    git(root, 'add', 'new.txt')
    const staged = await sc.commitMessagePrompt(root)
    expect(staged).toContain('+hello')
    expect(staged).not.toContain('not staged')
  })

  it('cleans what an agent answers', () => {
    expect(sc.cleanCommitMessage('```\nFix the thing.\n\n- why\n```')).toBe('Fix the thing\n\n- why')
    expect(sc.cleanCommitMessage('"Add x."')).toBe('Add x')
    expect(sc.cleanCommitMessage('Rename "a" to "b"')).toBe('Rename "a" to "b"')
    expect(sc.cleanCommitMessage('  ')).toBe('Update project files')
    const before = { base: 'main', title: 'Old', body: 'b', draft: false }
    expect(sc.parsePrFields('Sure:\n```json\n{"title":"New title.","body":"## Problem","draft":true}\n```', before)).toEqual({ base: 'main', title: 'New title', body: '## Problem', draft: true })
    expect(sc.parsePrFields('{"title":"","draft":"yes"}', before)).toEqual(before)
    expect(() => sc.parsePrFields('no json here', before)).toThrow("the agent's answer is not JSON")
  })

  it('shares the room between the files of a large diff', () => {
    const small = 'diff --git a/a b/a\n+x\n'
    const big = `diff --git a/big b/big\n${'+line of a generated file\n'.repeat(2000)}`
    const cut = truncateDiff(big + small, 4000)
    expect(cut.length).toBeLessThanOrEqual(4000)
    expect(cut).toContain(small)
    expect(cut).toMatch(/\+line of a generated file\n\.\.\.\(diff truncated, \d+ characters omitted\)\n/)
    expect(truncateDiff('short', 100)).toBe('short')
    // Never half a character.
    expect(truncateDiff('😀'.repeat(500), 101).isWellFormed()).toBe(true)
    expect(truncateDiff('😀'.repeat(500), 100).isWellFormed()).toBe(true)
  })
})
