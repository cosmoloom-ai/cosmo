import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commit, git, read, repo, tempDir, write } from './util/repo'
import { bin, program } from './util/sandbox'
import { workspace_trust } from '../../src/core/config'
import { gitStarts, which } from '../../src/core/process'
import { Store } from '../../src/core/store'
import * as workItems from '../../src/core/work_items'
import * as create from '../../src/core/worktree_create'
import { generatedName } from '../../src/core/worktree_create/names'
import { readCardPrs } from '../../src/core/worktree_create/pull_requests'
import * as meta from '../../src/core/worktree_meta'
import { WorktreeConfig } from '../../src/core/worktree_setup'
import { findBranch } from '../../src/core/worktrees'
import { pathFor, repoDir } from '../../src/core/worktrees/create'

beforeEach(() => {
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`)
  return () => vi.unstubAllEnvs()
})

/** A stand-in for `gh` that answers with `json`. */
const gh = (json: unknown): string => program('gh', `console.log(${JSON.stringify(JSON.stringify(json))})`)

/** A repository on `dev`, and its bare `origin` with `main`. */
function withOrigin(): { root: string; origin: string; base: string } {
  const [root, origin] = [repo(), tempDir()]
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  git(root, 'remote', 'add', 'origin', origin)
  git(root, 'push', '-q', 'origin', 'main')
  git(root, 'checkout', '-q', '-b', 'dev')
  return { root, origin, base: tempDir() }
}

const request = (root: string, base: string, more: Partial<create.CreateRequest> = {}): create.CreateRequest =>
  ({ root, base, name: '', from: '', pr: null, issue: null, parent: null, origin: 'app', cfg: WorktreeConfig.from(undefined), ...more })

const jobOf = (id: number): create.Job => create.jobs().find((job) => job.id === id)!

async function finished(id: number): Promise<create.Job> {
  if (jobOf(id).state.kind === 'running') {
    await new Promise<void>((done) => {
      const off = create.onChange(() => {
        if (jobOf(id).state.kind === 'running') return
        off()
        done()
      })
    })
  }
  return jobOf(id)
}

const branchesOf = (dir: string): string[] => git(dir, 'branch', '--format=%(refname:short)').split('\n')

describe('names', () => {
  it('reads shortcodes as emoji and emoji as words', () => {
    expect(create.expandShortcodes(':rocket: launch :nope: a:b')).toBe('🚀 launch :nope: a:b')
    expect(create.expandShortcodes(':nope:rocket:')).toBe(':nope🚀')
    expect(create.branchFromName('🚀 Launch page')).toBe('rocket-launch-page')
    expect(create.branchFromName('❤️ it')).toBe(create.branchFromName('❤ it'))
    expect([create.typingShortcode('fix :rock'), create.typingShortcode('fix: it'), create.typingShortcode('a')]).toEqual(['rock', null, null])
    const codes = create.shortcodeMatches(':rock', 5).map(([code]) => code)
    expect(codes).toContain('rocket')
    expect(codes.map((code) => code.length)).toEqual(codes.map((code) => code.length).sort((a, b) => a - b))
    expect(create.shortcodeMatches('', 5)).toEqual([])
  })

  it('keeps names in every language apart', () => {
    expect(create.branchFromName('Giriş ekranı düzelt')).toBe('giris-ekrani-duzelt')
    expect(create.branchFromName('Straße')).toBe('strasse')
    expect(create.branchFromName('ログイン 修正')).toBe('ログイン-修正')
  })

  it('makes one up that nothing uses', () => {
    const all = Array.from({ length: 2000 }, () => generatedName([]))
    const pool = new Set(all)
    expect(pool.size).toBeGreaterThan(20)
    const first = generatedName([])
    expect(generatedName([...fs.readFileSync('resources/data/creatures.txt', 'utf8').split('\n')])).toMatch(/-2$/)
    expect(first).toBe(first.toLowerCase())
  })

  it('finds the pull request in what was typed', () => {
    const refs = ['#123', '45', 'https://github.com/o/r/pull/77/files', 'feature', '0', 'https://github.com/o/r/issues/7'].map(create.parsePrRef)
    expect(refs).toEqual([123, 45, 77, null, null, null])
  })
})

describe('start points', () => {
  // G15
  it('are searched without starting git for every key', async () => {
    const { root } = withOrigin()
    const head = commit(root, 'on dev only')
    git(root, 'update-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    const starts = gitStarts()
    const all = await create.searchRefs(root, '')
    expect(all.map((r) => [r.name, r.kind])).toEqual([['dev', 'local'], ['main', 'local'], ['origin/main', 'remote']])
    for (const query of ['m', 'ma', 'mai', 'main']) expect((await create.searchRefs(root, query)).map((r) => r.name)).toEqual(['main', 'origin/main'])
    expect(gitStarts() - starts).toBe(1)
    for (let n = 7; n <= 40; n++) {
      const [found] = await create.searchRefs(root, head.slice(0, n))
      expect(found).toEqual({ name: head.slice(0, 12), kind: 'commit', detail: 'on dev only' })
    }
    expect(gitStarts() - starts).toBe(2)
    workspace_trust.setTrusted(root, false)
    const other = repo()
    workspace_trust.setTrusted(other, false)
    await expect(create.searchRefs(other, '')).rejects.toThrow()
  })
})

describe('the local base', () => {
  it('moves to the remote and back, its commits kept on a backup branch', async () => {
    const { root } = withOrigin()
    expect(await create.baseDivergence(root, 'origin/main')).toBeNull()
    git(root, 'checkout', '-q', 'main')
    const local = commit(root, 'local only')
    // Checked out: moving it would show the difference as changes.
    expect(await create.baseDivergence(root, 'origin/main')).toBeNull()
    git(root, 'checkout', '-q', 'dev')
    const d = (await create.baseDivergence(root, 'origin/main'))!
    expect(d).toMatchObject({ local: 'main', remote: 'origin/main', local_oid: local, local_only: 1 })
    expect(await create.baseDivergence(root, 'main')).toBeNull()

    expect(await create.syncBase(root, d)).toBe('main-backup')
    expect([git(root, 'rev-parse', 'main'), git(root, 'rev-parse', 'main-backup')]).toEqual([d.remote_oid, local])
    // It moved since: a second click changes nothing.
    await expect(create.syncBase(root, d)).rejects.toThrow()
    expect(branchesOf(root)).toEqual(['dev', 'main', 'main-backup'])
    git(root, 'checkout', '-q', 'main')
    await expect(create.undoSync(root, d)).rejects.toThrow('main is checked out in a worktree')
    git(root, 'checkout', '-q', 'dev')
    await create.undoSync(root, d)
    expect([git(root, 'rev-parse', 'main'), git(root, 'rev-parse', 'main-backup')]).toEqual([local, local])
    await expect(create.undoSync(root, d)).rejects.toThrow('main moved since the sync')
    expect(await create.syncBase(root, d)).toBe('main-backup-2')
  })
})

describe('a job', () => {
  it('creates the worktree and writes down what is known of it', async () => {
    const { root, base, origin } = withOrigin()
    const tip = commit(root, 'newer')
    git(root, 'push', '-q', 'origin', 'HEAD:main')
    git(root, 'update-ref', 'refs/remotes/origin/main', 'main')
    write(root, { '.env': 'KEY=1' })
    const cfg = { ...WorktreeConfig.from(undefined), include: ['.env'] }
    const id = create.start(request(root, base, { name: ':rocket: Launch', from: 'origin/main', parent: '/w/parent', cfg }))
    expect(jobOf(id).state).toEqual({ kind: 'running' })
    const job = await finished(id)
    expect(job).toMatchObject({ state: { kind: 'done' }, branch: 'rocket-launch', handled: false })
    // From the remote's present tip, not from what was known of it.
    expect(git(job.path!, 'rev-parse', 'HEAD')).toBe(tip)
    expect(git(origin, 'rev-parse', 'main')).toBe(tip)
    expect(read(job.path!, '.env')).toBe('KEY=1')
    const known = meta.load(new Store(root)).get(job.path!)
    expect(known).toMatchObject({ name: '🚀 Launch', origin: 'app', generated: false, shown: true, parent: meta.key('/w/parent') })
    create.markHandled(id)
    expect(jobOf(id).handled).toBe(true)
    create.dismiss(id)
    expect(create.jobs()).toEqual([])
  })

  it('makes a name up for a blank one, a different one each', async () => {
    const { root, base } = withOrigin()
    const ids = [create.start(request(root, base)), create.start(request(root, base))]
    const [a, b] = [await finished(ids[0]!), await finished(ids[1]!)]
    expect([a.state.kind, b.state.kind]).toEqual(['done', 'done'])
    expect(a.branch).not.toBe(b.branch)
    expect(meta.load(new Store(root)).get(a.path!)).toMatchObject({ generated: true, name: null })
    ids.forEach(create.dismiss)
  })

  it('takes the branch and the link of the issue while the name is the issue\'s', async () => {
    const { root, base } = withOrigin()
    const issue = { name: 'eng-123-fix-login', branch: 'ann/eng-123-fix-login', url: 'https://linear.app/acme/issue/ENG-123/fix-login' }
    const job = await finished(create.start(request(root, base, { name: issue.name, issue })))
    expect(job.branch).toBe('ann/eng-123-fix-login')
    expect(workItems.list(new Store(root), job.path!).map((link) => link.key)).toEqual(['ENG-123'])
    const renamed = await finished(create.start(request(root, base, { name: 'my own', issue })))
    expect(renamed.branch).toBe('my-own')
    expect(workItems.list(new Store(root), renamed.path!)).toEqual([])
    const odd = await finished(create.start(request(root, base, { name: 'x', issue: { ...issue, name: 'x', branch: 'bad branch..name' } })))
    expect(odd.branch).toBe('bad-branch-name')
    for (const { id } of create.jobs()) create.dismiss(id)
  })

  // G9: two clicks start one job
  it('is one for two clicks, and one per branch', async () => {
    const { root, base } = withOrigin()
    const id = create.start(request(root, base, { name: 'Same thing' }))
    expect(create.start(request(root, base, { name: ' Same thing' }))).toBe(id)
    const other = create.start(request(root, base, { name: 'same-thing' }))
    expect((await finished(id)).state.kind).toBe('done')
    expect((await finished(other)).state).toEqual({ kind: 'failed', value: 'a worktree for same-thing is being created already' })
    // Retried, it finds the worktree.
    const again = create.retry(other)!
    expect((await finished(again)).path).toBe(jobOf(id).path)
    expect(create.retry(again)).toBeNull()
    for (const { id } of create.jobs()) create.dismiss(id)
  })

  // G6
  it('takes back what it made when it is cancelled, and nothing else', async () => {
    const { root, base } = withOrigin()
    git(root, 'branch', 'mine')
    const stopAt = async (name: string, step: string): Promise<create.Job> => {
      const id = create.start(request(root, base, { name }))
      const off = create.onChange(() => {
        if (jobOf(id).step === step) create.cancel(id)
      })
      const job = await finished(id)
      off()
      return job
    }
    const fresh = await stopAt('fresh', 'copy')
    expect(fresh).toMatchObject({ state: { kind: 'cancelled' }, path: null, step: 'cancelling' })
    expect(await stopAt('fresh', 'checkout')).toMatchObject({ state: { kind: 'cancelled' } })
    expect(await stopAt('mine', 'copy')).toMatchObject({ state: { kind: 'cancelled' } })
    expect(branchesOf(root)).toEqual(['dev', 'main', 'mine'])
    expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(1)
    // A worktree it found stays, with all that is in it.
    const found = (await finished(create.start(request(root, base, { name: 'mine' })))).path!
    write(found, { 'work.txt': 'x' })
    await stopAt('mine', 'checkout')
    expect(read(found, 'work.txt')).toBe('x')
    for (const { id } of create.jobs()) create.dismiss(id)
  })

  // G4
  it.skipIf(process.platform === 'win32')('stops a fetch that hangs, and what the fetch started', async () => {
    const { root, base } = withOrigin()
    const started = path.join(tempDir(), 'pid')
    git(root, 'config', 'core.sshCommand', `sh -c 'echo $$ > "${started}"; exec sleep 60' --`)
    git(root, 'remote', 'set-url', 'origin', 'ssh://nowhere.invalid/r.git')
    const id = create.start(request(root, base, { name: 'x', from: 'origin/main' }))
    await vi.waitFor(() => expect(fs.readFileSync(started, 'utf8')).toMatch(/\d+\n/), 10_000)
    expect(jobOf(id).step).toBe('fetch')
    create.cancel(id)
    expect((await finished(id)).state).toEqual({ kind: 'cancelled' })
    const pid = Number(fs.readFileSync(started, 'utf8'))
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'), 10_000)
    expect(branchesOf(root)).toEqual(['dev', 'main'])
    create.dismiss(id)
  })

  // G6
  it.skipIf(process.platform === 'win32')('leaves a worktree that another program made meanwhile', async () => {
    const { root, base } = withOrigin()
    const folder = pathFor(base, root, 'x')
    // The `cosmo` command makes it right after the job looked for the branch.
    const wrapper = program(
      'git',
      `const { spawnSync } = require('child_process'), git = (...a) => spawnSync(${JSON.stringify(which('git'))}, a, { stdio: 'inherit' })
      const { status } = git(...args), folder = ${JSON.stringify(folder)}
      if (args.includes('for-each-ref') && args.includes('refs/heads/x') && !fs.existsSync(folder)) {
        git('-C', ${JSON.stringify(root)}, 'worktree', 'add', '-q', '-b', 'x', folder)
        fs.writeFileSync(path.join(folder, 'work.txt'), 'x')
      }
      process.exit(status)`
    )
    // In a folder of its own: where a program was found is remembered for a while.
    const first = tempDir()
    fs.renameSync(wrapper, path.join(first, 'git'))
    vi.stubEnv('PATH', `${first}${path.delimiter}${process.env.PATH}`)
    const id = create.start(request(root, base, { name: 'x' }))
    const off = create.onChange(() => {
      if (jobOf(id).step === 'checkout') create.cancel(id)
    })
    await finished(id)
    off()
    expect(read(folder, 'work.txt')).toBe('x')
    expect(branchesOf(root)).toEqual(['dev', 'main', 'x'])
    create.dismiss(id)
  })

  it.skipIf(process.platform === 'win32')('that a hook of the repository refuses leaves nothing', async () => {
    const { root, base } = withOrigin()
    const hooks = path.join(root, '.git/hooks')
    fs.mkdirSync(hooks, { recursive: true })
    fs.writeFileSync(path.join(hooks, 'post-checkout'), '#!/bin/sh\necho "git-lfs was not found" >&2\nexit 2\n', { mode: 0o755 })
    git(root, 'branch', 'mine')
    for (const name of ['x', 'mine']) {
      const job = await finished(create.start(request(root, base, { name })))
      expect(job.state).toEqual({ kind: 'failed', value: expect.stringContaining('git-lfs was not found') })
      create.dismiss(job.id)
    }
    expect(branchesOf(root)).toEqual(['dev', 'main', 'mine'])
    expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(1)
    expect(fs.readdirSync(repoDir(base, root))).toEqual([])
  })

  it('says why it failed, and leaves nothing', async () => {
    const { root, base } = withOrigin()
    const job = await finished(create.start(request(root, base, { name: 'x', from: 'origin/nope' })))
    expect(job.state).toMatchObject({ kind: 'failed', value: expect.stringMatching(/^git fetch origin nope failed: /) })
    expect(branchesOf(root)).toEqual(['dev', 'main'])
    create.dismiss(job.id)
  })

  // G2
  it('drops the commands of a repository the user does not trust', async () => {
    const { root, base } = withOrigin()
    workspace_trust.setTrusted(root, false)
    const cfg = WorktreeConfig.from({ setup: ['touch ran'], tabs: [{ title: 'Dev', command: 'touch ran' }] })
    const job = await finished(create.start(request(root, base, { name: 'x', cfg })))
    expect(job.state.kind).toBe('done')
    expect([job.req.cfg.setup, job.req.cfg.tabs.map((tab) => tab.command)]).toEqual([[], ['']])
    create.dismiss(job.id)
  })

  it('makes a task folder in a project of several repositories', async () => {
    const project = tempDir()
    for (const name of ['api', 'web']) {
      fs.mkdirSync(path.join(project, name))
      git(path.join(project, name), 'init', '-q', '-b', 'main')
      commit(path.join(project, name), 'init', { 'a.txt': '' })
    }
    const job = await finished(create.start(request(project, tempDir(), { name: 'Checkout flow' })))
    expect(job).toMatchObject({ state: { kind: 'done' }, branch: 'checkout-flow' })
    expect(fs.existsSync(path.join(job.path!, 'web', 'a.txt'))).toBe(true)
    expect(meta.load(new Store(project)).get(job.path!)).toMatchObject({ name: 'Checkout flow', shown: true })
    create.dismiss(job.id)
  })
})

describe('a pull request', () => {
  /** Someone else's clone, which pushes to the origin. */
  function other(origin: string): string {
    const dir = path.join(tempDir(), 'clone')
    git(path.dirname(dir), 'clone', '-q', origin, dir)
    return dir
  }

  it('of this repository is checked out on its own branch, which follows the remote\'s', async () => {
    const { root, origin, base } = withOrigin()
    const clone = other(origin)
    git(clone, 'checkout', '-q', '-b', 'feat')
    const head = commit(clone, 'work', { 'f.txt': '' })
    git(clone, 'push', '-q', 'origin', 'feat')
    gh({ number: 7, title: 'Add f', headRefName: 'feat', isCrossRepository: false, url: 'https://github.com/o/r/pull/7' })
    const job = await finished(create.start(request(root, base, { pr: 7 })))
    expect(job).toMatchObject({ state: { kind: 'done' }, branch: 'feat' })
    expect(git(job.path!, 'rev-parse', 'HEAD', '@{u}').split('\n')).toEqual([head, head])
    expect(git(job.path!, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/feat')
    expect(meta.load(new Store(root)).get(job.path!)).toMatchObject({ pr: 7, origin: 'pr', name: '#7 Add f' })
    create.dismiss(job.id)
  })

  // G14
  it('of a fork is brought to its present head, but not over work of the user\'s', async () => {
    const { root, origin, base } = withOrigin()
    const clone = other(origin)
    const push = (message: string): string => {
      const head = commit(clone, message)
      git(clone, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/8/head')
      return head
    }
    gh({ number: 8, title: 'From a fork', headRefName: 'main', isCrossRepository: true, url: 'https://github.com/o/r/pull/8' })
    push('first')
    const first = await finished(create.start(request(root, base, { pr: 8 })))
    expect(first.branch).toBe('pr-8')
    git(root, 'worktree', 'remove', first.path!)
    const second = push('second')
    const job = await finished(create.start(request(root, base, { pr: 8 })))
    expect(git(job.path!, 'rev-parse', 'HEAD')).toBe(second)
    expect(git(root, 'for-each-ref', 'refs/cosmo')).toBe('')
    // The user's own commit on it.
    const own = commit(job.path!, 'mine')
    git(root, 'worktree', 'remove', job.path!)
    push('third')
    const refused = await finished(create.start(request(root, base, { pr: 8 })))
    expect(refused.state).toMatchObject({ kind: 'failed', value: expect.stringContaining('the local branch pr-8 has commits that are not on pull request #8') })
    expect(git(root, 'rev-parse', 'pr-8')).toBe(own)
    for (const { id } of create.jobs()) create.dismiss(id)
  })

  it('is fetched from the remote its repository is, and its new branch goes when it is cancelled', async () => {
    const { root, origin, base } = withOrigin()
    git(origin, 'update-ref', 'refs/pull/9/head', 'main')
    git(root, 'remote', 'set-url', 'origin', 'https://github.invalid/me/r.git')
    git(root, 'remote', 'add', 'upstream', 'https://github.invalid/o/r.git')
    git(root, 'config', `url.${origin}.insteadOf`, 'https://github.invalid/o/r.git')
    gh({ number: 9, title: 't', headRefName: 'x', isCrossRepository: true, url: 'https://github.com/o/r/pull/9' })
    const id = create.start(request(root, base, { pr: 9 }))
    const off = create.onChange(() => {
      if (jobOf(id).step === 'copy') create.cancel(id)
    })
    expect((await finished(id)).state).toEqual({ kind: 'cancelled' })
    off()
    expect(branchesOf(root)).toEqual(['dev', 'main'])
    const job = await finished(create.start(request(root, base, { pr: 9 })))
    expect(job.branch).toBe('pr-9')
    expect((await findBranch(root, 'pr-9'))?.path).toBe(job.path)
    for (const { id } of create.jobs()) create.dismiss(id)
  })
})

describe('the pull requests on the cards', () => {
  const list = [
    { number: 7, url: 'u', headRefName: 'feat', isDraft: true, reviewDecision: 'APPROVED', statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'lint', status: 'IN_PROGRESS' }] },
    { number: 8, url: 'v', headRefName: 'main', isCrossRepository: true, statusCheckRollup: null, reviewDecision: '' }
  ]

  it('count the checks, and a fork\'s `main` is not ours', () => {
    const cards = readCardPrs(list)
    expect(cards.get('feat')).toEqual({ number: 7, url: 'u', failed: 1, pending: 1, draft: true, review: 'APPROVED' })
    expect([...cards.keys()]).toEqual(['feat', 'pr-8'])
    expect(readCardPrs('nope').size).toBe(0)
  })

  it('stay while GitHub cannot be asked', async () => {
    const root = repo()
    program('gh', 'console.error("error connecting to api.github.com"); process.exit(1)')
    expect((await create.cardPrs(root)).size).toBe(0)
    gh(list)
    expect((await create.cardPrs(root)).size).toBe(2)
    program('gh', 'console.error("error connecting to api.github.com"); process.exit(1)')
    expect((await create.cardPrs(root)).size).toBe(2)
  })
})

it('deletes the branches the user looked at, and says which stayed', async () => {
  const root = repo()
  git(root, 'checkout', '-q', '-b', 'side')
  commit(root, 'only here')
  git(root, 'checkout', '-q', 'main')
  const failed = await create.forceDeleteBranches(root, ['side', 'nope'])
  expect(failed.map(([branch]) => branch)).toEqual(['nope'])
  expect(branchesOf(root)).toEqual(['main'])
})
