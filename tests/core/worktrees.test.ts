import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { commit, git, read, repo, tempDir, write } from './util/repo'
import { bin, home, program } from './util/sandbox'
import { workspace_trust } from '../../src/core/config'
import { createWorktree, mayRead } from '../../src/core/git'
import { run } from '../../src/core/git_ops'
import { gitStarts, which } from '../../src/core/process'
import { WorktreeConfig } from '../../src/core/worktree_setup'
import * as worktrees from '../../src/core/worktrees'
import { parseList } from '../../src/core/worktrees/list'
import { pathFor } from '../../src/core/worktrees/create'
import { KEPT_FOR, StatusReader } from '../../src/core/worktrees/status'

const noSetup = WorktreeConfig.from(undefined)
const quiet = (): void => {}

/** A worktree of `root` on a new branch, made by plain git. */
function linked(root: string, branch: string, ...from: string[]): string {
  const folder = path.join(tempDir(), 'wt')
  git(root, 'worktree', 'add', '-q', '-b', branch, folder, ...from)
  return folder
}

/** A repository and its bare `origin`, with `main` pushed. */
function withOrigin(): { root: string; origin: string } {
  const [root, origin] = [repo(), tempDir()]
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  git(root, 'remote', 'add', 'origin', origin)
  git(root, 'push', '-q', '-u', 'origin', 'main')
  return { root, origin }
}

const byBranch = (items: worktrees.WorktreeInfo[], branch: string): worktrees.WorktreeInfo => items.find((w) => w.branch === branch)!

describe('names and places', () => {
  it('names a branch after its task', () => {
    expect(worktrees.taskBranchName('Fix the login', [])).toBe('cosmo/fix-the-login')
    expect(worktrees.taskBranchName('Fix the login', ['cosmo/Fix-The-Login', 'cosmo/fix-the-login-2'])).toBe('cosmo/fix-the-login-3')
    expect(worktrees.taskBranchName('日本語', [])).toBe('cosmo/task')
    expect(worktrees.taskBranchName('Giriş ekranını düzelt', [])).toBe('cosmo/giris-ekranini-duzelt')
    expect(worktrees.taskBranchName('a'.repeat(47) + ' bcd', [])).toBe(`cosmo/${'a'.repeat(47)}`)
  })

  it('keeps the folder names the app has always used', () => {
    expect(worktrees.defaultBase()).toBe(path.join(home, '.cosmo', 'worktrees'))
    const root = tempDir()
    const folder = worktrees.repoDir('/base', root)
    expect(path.basename(folder)).toMatch(new RegExp(`^${path.basename(root)}-[0-9a-f]{8}$`))
    expect(path.basename(pathFor('/base', root, 'cosmo/ann/fix it'))).toBe('cosmo-ann-fix-it')
    expect(path.basename(pathFor('/base', root, '//'))).toBe('worktree')
  })

  // G6
  it('gives two branches whose folders collide a folder each, and a branch its own again', async () => {
    const [root, base] = [repo(), tempDir()]
    const first = await worktrees.create(root, base, 'feat/a', null, noSetup, quiet)
    const second = await worktrees.create(root, base, 'feat-a', null, noSetup, quiet)
    expect([path.basename(first), path.basename(second)]).toEqual(['feat-a', 'feat-a-2'])
    expect(git(first, 'branch', '--show-current')).toBe('feat/a')
    expect(git(second, 'branch', '--show-current')).toBe('feat-a')
    expect(await worktrees.freePathFor(base, root, 'feat/a')).toBe(first)
    expect(await worktrees.create(root, base, 'feat/a', null, noSetup, quiet)).toBe(first)
    // Files of something else are not built upon; an empty folder is free.
    const other = pathFor(base, root, 'other')
    write(other, { 'notes.txt': 'mine' })
    expect(await worktrees.freePathFor(base, root, 'other')).toBe(`${other}-2`)
    fs.mkdirSync(pathFor(base, root, 'empty'), { recursive: true })
    expect(await worktrees.freePathFor(base, root, 'empty')).toBe(pathFor(base, root, 'empty'))
  })
})

describe('the list', () => {
  it('comes from the files of git, without starting it, whoever made the worktrees', async () => {
    const root = repo()
    const one = linked(root, 'one')
    const two = linked(root, 'dir/two')
    git(two, 'checkout', '-q', '--detach')
    git(root, 'worktree', 'lock', one)
    git(root, 'pack-refs', '--all')
    const gone = linked(root, 'gone')
    fs.rmSync(gone, { recursive: true })
    const starts = gitStarts()
    const items = await worktrees.list(two)
    expect(gitStarts()).toBe(starts)
    const head = git(root, 'rev-parse', 'HEAD')
    const none = { status: null, locked: false, prunable: false, is_main: false, head }
    expect(items[0]).toEqual({ ...none, path: root, branch: 'main', is_main: true })
    expect(items).toHaveLength(4)
    expect(items).toContainEqual({ ...none, path: one, branch: 'one', locked: true })
    expect(items).toContainEqual({ ...none, path: two, branch: null })
    expect(items).toContainEqual({ ...none, path: gone, branch: 'gone', prunable: true })
    expect(await worktrees.findBranch(root, 'one')).toMatchObject({ path: one })
    expect(await worktrees.findBranch(root, 'gone')).toBeNull()
    expect(await worktrees.list(tempDir())).toEqual([])
  })

  it('says the same as git, also with refs in the other format and with relative links', async () => {
    const root = repo()
    linked(root, 'one')
    git(linked(root, 'two'), 'checkout', '-q', '--detach')
    const told = parseList(git(root, 'worktree', 'list', '--porcelain'))
    expect(told.map((w) => w.branch).sort()).toEqual([null, 'main', 'one'].sort())
    expect(await worktrees.list(root)).toEqual(expect.arrayContaining(told))
  })

  // G1
  it('shows names in a folder that is not trusted, and starts nothing there', async () => {
    const root = repo()
    linked(root, 'one')
    workspace_trust.setTrusted(root, false)
    const starts = gitStarts()
    const items = await worktrees.withStatus(root)
    expect(items.map((w) => [w.branch, w.status])).toEqual([['main', null], ['one', null]])
    expect(gitStarts()).toBe(starts)
  })
})

describe('statuses', () => {
  it('count commits against the upstream, else against the main branch', async () => {
    const { root } = withOrigin()
    const own = linked(root, 'own')
    commit(own, 'o', { 'o.txt': 'o\n' })
    commit(root, 'm', { 'm.txt': 'm\n' })
    const pushed = linked(root, 'pushed')
    git(pushed, 'push', '-q', '-u', 'origin', 'pushed')
    commit(pushed, 'p', { 'p.txt': 'p\n' })
    // A folder of new files is one change; Cosmo's own files are none.
    write(pushed, { 'new/1.txt': '', 'new/2.txt': '', 'a.txt': 'changed\n', '.cosmo/state.json': '{}' })
    const items = await worktrees.withStatus(root)
    expect(byBranch(items, 'main').status).toEqual({ ahead: 1, behind: 0, dirty: 0, base: 'origin/main' })
    expect(byBranch(items, 'own').status).toEqual({ ahead: 1, behind: 1, dirty: 0, base: 'main' })
    expect(byBranch(items, 'pushed').status).toEqual({ ahead: 1, behind: 0, dirty: 2, base: 'origin/pushed' })
    // Its remote branch is gone: against main again.
    git(root, 'push', '-q', 'origin', '--delete', 'pushed')
    expect(byBranch(await worktrees.withStatus(root), 'pushed').status).toEqual({ ahead: 1, behind: 0, dirty: 2, base: 'main' })
  })

  // G5
  it('are not known where git fails: that is not "nothing changed"', async () => {
    const root = repo()
    const broken = linked(root, 'broken')
    write(broken, { 'mine.txt': 'x' })
    fs.writeFileSync(path.join(git(broken, 'rev-parse', '--git-dir'), 'index'), 'garbage')
    expect(byBranch(await worktrees.withStatus(root), 'broken').status).toBeNull()
  })

  // G10
  it('are read again only where something may have changed', async () => {
    const { root } = withOrigin()
    const [quietOne, busyOne] = [linked(root, 'quiet'), linked(root, 'busy')]
    const reader = new StatusReader()
    await reader.read(root)
    const startsFor = async (busy: string[] = []): Promise<number> => {
      const starts = gitStarts()
      await reader.read(root, busy)
      return gitStarts() - starts
    }
    // The main checkout always.
    expect(await startsFor()).toBe(1)
    expect(await startsFor([path.join(busyOne, 'src')])).toBe(2)
    // Its last edits, after the agent has gone.
    write(busyOne, { 'late.txt': '' })
    expect(await startsFor()).toBe(2)
    expect(byBranch(await reader.read(root), 'busy').status?.dirty).toBe(1)
    expect(await startsFor()).toBe(1)
    // Staged by hand.
    write(quietOne, { 'x.txt': '' })
    git(quietOne, 'add', '-A')
    expect(byBranch(await reader.read(root), 'quiet').status?.dirty).toBe(1)
    expect(await startsFor()).toBe(1)
    // A commit moves the count, and one on main moves it for both.
    commit(quietOne, 'x')
    expect(byBranch(await reader.read(root), 'quiet').status).toMatchObject({ ahead: 1, dirty: 0 })
    commit(root, 'm')
    expect(byBranch(await reader.read(root), 'busy').status).toMatchObject({ behind: 1 })
  })

  // G10
  it('are read again after a minute, for what nothing here noticed', async () => {
    const { root } = withOrigin()
    const quiet = linked(root, 'quiet')
    const reader = new StatusReader()
    await reader.read(root)
    write(quiet, { 'x.txt': '' })
    expect(byBranch(await reader.read(root), 'quiet').status?.dirty).toBe(0)
    const now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now + KEPT_FOR)
    try {
      expect(byBranch(await reader.read(root), 'quiet').status?.dirty).toBe(1)
    } finally {
      clock.mockRestore()
    }
  })

  it('see a push of another checkout to the upstream', async () => {
    const { root } = withOrigin()
    const side = linked(root, 'side')
    git(side, 'push', '-q', '-u', 'origin', 'side')
    const reader = new StatusReader()
    expect(byBranch(await reader.read(root), 'side').status?.behind).toBe(0)
    git(root, 'push', '-q', 'origin', `${commit(root, 'more')}:refs/heads/side`)
    expect(byBranch(await reader.read(root), 'side').status?.behind).toBe(1)
  })
})

describe('creating', () => {
  it('copies files, runs the setup and gives its output', async () => {
    const [root, base] = [repo(), tempDir()]
    write(root, { '.env': 'KEY=1\n' })
    const cfg = { ...noSetup, include: ['.env'], setup: ['echo ready > ready.txt', 'echo said'] }
    const lines: string[] = []
    const folder = await worktrees.create(root, base, 'cosmo/x', 'main', cfg, (line) => lines.push(line))
    expect(path.dirname(folder)).toBe(worktrees.repoDir(base, root))
    expect(read(folder, '.env')).toBe('KEY=1\n')
    expect(read(folder, 'ready.txt').trim()).toBe('ready')
    expect(lines).toEqual(['⧉ copied .env', '$ echo ready > ready.txt', '$ echo said', 'said'])
    const failing = worktrees.create(root, base, 'cosmo/y', null, { ...noSetup, setup: ['exit 3'] }, quiet)
    await expect(failing).rejects.toThrow('worktree setup failed (.cosmo/worktree.json)')
  })

  it('works while others are taken away, as many agents do', { timeout: 180_000 }, async () => {
    const [root, base] = [repo(), tempDir()]
    const failed: string[] = []
    const say = (e: Error): void => void failed.push(e.message)
    let isOver = false
    const pruning = Array.from({ length: 6 }, async () => {
      while (!isOver) await run(root, ['worktree', 'prune']).catch(say)
    })
    await Promise.all(Array.from({ length: 6 }, async (_, lane) => {
      for (let n = 0; n < 12; n++) {
        const tree = path.join(base, `${lane}-${n}`)
        await createWorktree(root, tree, `b-${lane}-${n}`).catch(say)
        await run(root, ['worktree', 'remove', '--force', tree]).catch(say)
      }
    }))
    isOver = true
    await Promise.all(pruning)
    expect(failed).toEqual([])
  })

  it('does not follow the branch it starts from', async () => {
    const { root } = withOrigin()
    const folder = await worktrees.create(root, tempDir(), 'cosmo/x', 'origin/main', noSetup, quiet)
    expect(() => git(folder, 'rev-parse', '@{u}')).toThrow()
  })
})

describe('removing', () => {
  const remove = (root: string, folder: string, force = false): Promise<worktrees.Removed> => worktrees.remove(root, folder, noSetup, force, true)

  // G5
  it('refuses to lose changes, and what git could not look at', async () => {
    const root = repo()
    const folder = linked(root, 'side')
    write(root, { '.gitignore': '.env\n' })
    commit(root, 'ignore')
    git(folder, 'merge', '-q', 'main')
    write(folder, { 'new/1.txt': '', 'a.txt': 'changed\n', '.env': 'KEY=1', '.cosmo/state.json': '{}' })
    expect(await worktrees.inspectRemoval(folder)).toEqual({ dirty: ['a.txt', 'new/'], ignored: ['.env'], unchecked: null })
    await expect(remove(root, folder)).rejects.toThrow('it has uncommitted changes')
    // Whoever has to stop something first can ask the same without a change.
    await expect(worktrees.checkRemoval(root, folder, false)).rejects.toThrow('it has uncommitted changes')
    await expect(worktrees.checkRemoval(root, root, true)).rejects.toThrow('the main checkout cannot be removed')
    expect(await worktrees.checkRemoval(root, folder, true)).toMatchObject({ branch: 'side' })

    const dotGit = read(folder, '.git')
    fs.rmSync(path.join(folder, '.git'))
    expect(await worktrees.inspectRemoval(folder)).toMatchObject({ dirty: [], unchecked: `${folder} has no .git` })
    await expect(remove(root, folder)).rejects.toThrow(`could not check it for uncommitted changes (${folder} has no .git)`)
    write(folder, { '.git': dotGit })
    fs.writeFileSync(path.join(root, '.git/worktrees/wt/index'), 'garbage')
    expect((await worktrees.inspectRemoval(folder)).unchecked).toMatch(/^git status: /)
    await expect(remove(root, folder)).rejects.toThrow(/^could not check it/)
    expect(read(folder, 'a.txt')).toBe('changed\n')
  })

  it('deletes the folder and a merged branch, and keeps a branch with commits merged nowhere', async () => {
    const root = repo()
    const [merged, unmerged] = [linked(root, 'merged'), linked(root, 'unmerged')]
    commit(unmerged, 'only here')
    expect(await remove(root, merged)).toEqual({ branch_kept: null })
    expect(await remove(root, unmerged)).toEqual({ branch_kept: 'unmerged' })
    expect([fs.existsSync(merged), fs.existsSync(unmerged)]).toEqual([false, false])
    expect(git(root, 'branch', '--format=%(refname:short)').split('\n')).toEqual(['main', 'unmerged'])
    expect(await worktrees.list(root)).toHaveLength(1)
  })

  it('never removes the main checkout, a locked worktree or a folder that is none', async () => {
    const root = repo()
    const locked = linked(root, 'locked')
    git(root, 'worktree', 'lock', locked)
    await expect(remove(root, root, true)).rejects.toThrow('the main checkout cannot be removed')
    await expect(remove(root, locked, true)).rejects.toThrow('this worktree is locked')
    const other = tempDir()
    write(other, { 'mine.txt': 'x' })
    await expect(remove(root, other, true)).rejects.toThrow()
    expect(read(other, 'mine.txt')).toBe('x')
    expect(fs.existsSync(locked)).toBe(true)
  })

  it('goes on where an earlier try stopped, once the user forces it', async () => {
    const root = repo()
    const folder = linked(root, 'half')
    fs.rmSync(path.join(folder, '.git'))
    await expect(remove(root, folder)).rejects.toThrow(/has no \.git/)
    expect(await remove(root, folder, true)).toEqual({ branch_kept: null })
    expect(fs.existsSync(folder)).toBe(false)
    expect(await worktrees.list(root)).toHaveLength(1)
  })

  it('deletes what git left behind when it forgot the worktree halfway', async () => {
    const root = repo()
    const folder = linked(root, 'held')
    const real = which('git')!
    program('git', `
      if (!args.includes('remove')) process.exit(require('child_process').spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status)
      fs.rmSync(${JSON.stringify(path.join(root, '.git/worktrees/wt'))}, { recursive: true })
      fs.rmSync(${JSON.stringify(path.join(folder, '.git'))})
      console.error('error: failed to delete: Directory not empty')
      process.exit(255)`)
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`)
    expect(await remove(root, folder)).toEqual({ branch_kept: null })
    vi.unstubAllEnvs()
    expect(fs.existsSync(folder)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says which folder it could not delete', async () => {
    const root = repo()
    const folder = linked(root, 'held')
    commit(folder, 'x', { 'sub/x.txt': '' })
    fs.chmodSync(path.join(folder, 'sub'), 0o555)
    await expect(remove(root, folder)).rejects.toThrow(`could not delete ${folder}: Permission denied`)
    fs.chmodSync(path.join(folder, 'sub'), 0o755)
  })

  // G5
  it('keeps what was written after the look, as git refuses then', async () => {
    const root = repo()
    const folder = linked(root, 'side')
    const cfg = { ...noSetup, archive: ['echo report > report.txt'] }
    await expect(worktrees.remove(root, folder, cfg, false, true)).rejects.toThrow('untracked files')
    expect(read(folder, 'report.txt').trim()).toBe('report')
    expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(2)
  })

  it('runs the archive scripts first, but only when it will remove', async () => {
    const root = repo()
    const folder = linked(root, 'side')
    const log = path.join(tempDir(), 'archived')
    // `cmd.exe` runs them on Windows.
    const name = process.platform === 'win32' ? '%COSMO_WORKSPACE_NAME%' : '"$COSMO_WORKSPACE_NAME"'
    const cfg = { ...noSetup, archive: [`echo ${name} >> "${log}"`] }
    write(folder, { 'x.txt': '' })
    await expect(worktrees.remove(root, folder, cfg, false, false)).rejects.toThrow('uncommitted')
    expect(fs.existsSync(log)).toBe(false)
    await worktrees.remove(root, folder, cfg, true, false)
    expect(fs.readFileSync(log, 'utf8').trim()).toBe('wt')
    expect(mayRead(root)).toBe(true)
    expect(git(root, 'branch', '--format=%(refname:short)')).toContain('side')
  })
})
