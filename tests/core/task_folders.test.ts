import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { commit, git, read, tempDir, write } from './util/repo'
import { workspace_trust } from '../../src/core/config'
import * as cosmoGit from '../../src/core/git'
import { gitStarts } from '../../src/core/process'
import * as taskFolders from '../../src/core/task_folders'
import { folderSegment } from '../../src/core/task_folders/create'
import { MANIFEST, safeRel } from '../../src/core/task_folders/manifest'
import { scanMembers } from '../../src/core/task_folders/members'
import * as worktrees from '../../src/core/worktrees'

function makeRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  commit(dir, 'init', { 'README.md': 'x\n' })
}

/** A plain folder with two repositories (one nested) and loose files. */
function makeProject(): string {
  const project = path.join(tempDir(), 'acme')
  makeRepo(path.join(project, 'api'))
  makeRepo(path.join(project, 'services', 'web'))
  makeRepo(path.join(project, 'node_modules', 'dep'))
  write(project, { 'AGENTS.md': 'shared\n', 'docs/a.md': 'a\n' })
  return project
}

const request = (project: string, more: Partial<taskFolders.CreateRequest> = {}): taskFolders.CreateRequest =>
  ({ project, base_dir: path.join(path.dirname(project), 'wt'), branch: 'checkout-flow', base_branch: 'main', member_bases: new Map(), ...more })

const api = (tf: taskFolders.TaskFolder): taskFolders.MemberCheckout => tf.members.find((m) => m.member_id === 'api')!
const branchesOf = (dir: string): string[] => git(dir, 'branch', '--format=%(refname:short)').split('\n')

describe('projects of several repositories', () => {
  it('are plain folders with repositories in them', async () => {
    const project = makeProject()
    expect((await scanMembers(project)).map((m) => m.id)).toEqual(['api', 'services/web'])
    expect(await taskFolders.isMultiRepo(project)).toBe(true)
    expect(await taskFolders.isMultiRepo(path.join(project, 'api'))).toBe(false)
    expect(await taskFolders.isMultiRepo(path.join(project, 'docs'))).toBe(false)
    expect(await taskFolders.isMultiRepo(path.join(project, 'missing'))).toBe(false)
  })

  it('are searched three folders deep, not in hidden ones', async () => {
    const dir = tempDir()
    for (const at of ['a/b/c', 'a/b2/c/d', 'x/.hidden/r', '.top']) makeRepo(path.join(dir, at))
    expect((await scanMembers(dir)).map((m) => m.id)).toEqual(['.top', 'a/b/c'])
    expect(await scanMembers(dir, 1)).toHaveLength(1)
  })
})

describe('a task folder', () => {
  it('has a worktree of every repository on one branch, and links to the rest', async () => {
    const project = makeProject()
    write(path.join(project, 'api'), { '.cosmo/worktree.json': '{"include":[".env"]}', '.env': 'KEY=1' })
    const tf = await taskFolders.create(request(project))
    expect([tf.branch_name, path.basename(tf.task_root)]).toEqual(['checkout-flow', 'checkout-flow'])
    expect(tf.members.map((m) => [m.member_id, m.relative_path, m.branch_created])).toEqual([['api', 'api', true], ['services/web', 'services/web', true]])
    for (const m of tf.members) expect(git(m.checkout_path, 'branch', '--show-current')).toBe('checkout-flow')
    expect(read(tf.task_root, 'docs/a.md')).toBe('a\n')
    expect(read(tf.task_root, 'api/.env')).toBe('KEY=1')
    expect(tf.linked_root_entries).toEqual(['AGENTS.md', 'docs', 'node_modules'])
    expect(taskFolders.read(tf.task_root)).toEqual(tf)
    expect(taskFolders.list(project)).toEqual([tf])
    expect(taskFolders.containing(path.join(tf.task_root, 'api', 'src'))).toEqual(tf)
    expect(taskFolders.containing(project)).toBeNull()
    const second = await taskFolders.create(request(project))
    expect([second.branch_name, path.basename(second.task_root)]).toEqual(['checkout-flow-2', 'checkout-flow-2'])
    expect(folderSegment('Feat/Checkout  Flow!')).toBe('feat-checkout-flow')
  })

  // G18
  it.each([['another name', false], ['a copy', true]])('has the files of the project as %s where they cannot be linked', async (_, otherDrive) => {
    const project = makeProject()
    const link = fsp.symlink
    const refuse = (code: string) => async (): Promise<never> => Promise.reject(Object.assign(new Error(code), { code }))
    vi.spyOn(fsp, 'symlink').mockImplementation(async (from, to, type) => (type === 'file' ? refuse('EPERM')() : link(from, to, type)))
    if (otherDrive) vi.spyOn(fsp, 'link').mockImplementation(refuse('EXDEV'))
    const tf = await taskFolders.create(request(project)).finally(() => vi.restoreAllMocks())
    workspace_trust.setTrusted(project, true)
    expect([tf.linked_root_entries, read(tf.task_root, 'AGENTS.md')]).toEqual([['AGENTS.md', 'docs', 'node_modules'], 'shared\n'])
    expect((await taskFolders.inspectRemoval(tf)).dirty).toEqual([])
    // Another file in its place is work that only this folder has.
    fs.rmSync(path.join(tf.task_root, 'AGENTS.md'))
    write(tf.task_root, { 'AGENTS.md': 'mine!!\n' })
    expect((await taskFolders.inspectRemoval(tf)).dirty).toEqual(['AGENTS.md'])
    write(tf.task_root, { 'AGENTS.md': 'shared\n' })
    await taskFolders.remove(tf.task_root, false)
    expect([fs.existsSync(tf.task_root), read(project, 'AGENTS.md')]).toEqual([false, 'shared\n'])
  })

  // G6
  it('leaves nothing behind when it cannot be made, or is stopped', async () => {
    const project = makeProject()
    const bad = taskFolders.create(request(project, { branch: 'other', member_bases: new Map([['services/web', 'nope']]) }))
    await expect(bad).rejects.toThrow('base branch nope not found in services/web')
    git(path.join(project, 'api'), 'branch', 'mine')
    await expect(taskFolders.create(request(project, { branch: 'mine', member_bases: new Map([['services/web', 'nope']]) }))).rejects.toThrow()
    await expect(taskFolders.create(request(project, { branch: 'late' }), AbortSignal.abort())).rejects.toThrow()
    expect(branchesOf(path.join(project, 'api'))).toEqual(['main', 'mine'])
    expect(branchesOf(path.join(project, 'services/web'))).toEqual(['main'])
    expect(git(path.join(project, 'api'), 'worktree', 'list').split('\n')).toHaveLength(1)
    expect(fs.readdirSync(worktrees.repoDir(path.join(path.dirname(project), 'wt'), project))).toEqual([])
    expect(taskFolders.list(project)).toEqual([])
    await expect(taskFolders.create(request(path.join(project, 'api')))).rejects.toThrow('is a Git checkout')
    await expect(taskFolders.create(request(path.join(project, 'docs')))).rejects.toThrow('no Git repositories')
    await expect(taskFolders.create(request(project, { branch: '--force' }))).rejects.toThrow('invalid branch name')
  })

  // G1, G2
  it('is covered by the trust of its project, and starts no git before', async () => {
    const project = makeProject()
    const tf = await taskFolders.create(request(project))
    write(api(tf).checkout_path, { 'new.txt': 'n\n' })
    const starts = gitStarts()
    expect(await taskFolders.status(tf)).toEqual([])
    expect((await taskFolders.asWorktrees(project)).map((w) => [w.branch, w.status])).toEqual([[null, null], ['checkout-flow', null]])
    expect(gitStarts()).toBe(starts)
    workspace_trust.setTrusted(project, true)
    expect(cosmoGit.mayRun(api(tf).checkout_path)).toBe(true)
    const status = await taskFolders.status(tf)
    expect(status.map((s) => [s.member.member_id, s.branch, s.changes.length, s.has_upstream, s.error])).toEqual([
      ['api', 'checkout-flow', 1, false, null], ['services/web', 'checkout-flow', 0, false, null]
    ])
    expect((await worktrees.withStatus(project))[1]?.status).toMatchObject({ dirty: 1 })
  })

  it('takes no path from a manifest that came with a copied folder', () => {
    const project = makeProject()
    const [evil, root] = [path.join(tempDir(), 'evil'), tempDir()]
    makeRepo(evil)
    makeRepo(path.join(root, 'own'))
    fs.mkdirSync(path.join(root, 'api'))
    const member = (relativePath: string, sourcePath: string): object =>
      ({ memberId: relativePath, displayName: 'x', kind: 'git', sourcePath, checkoutPath: evil, relativePath, branch: 'x', branchCreated: true })
    const source = path.join(project, 'api')
    const manifest = (members: object[]): void =>
      write(root, { [MANIFEST]: JSON.stringify({ id: '1', projectRoot: project, taskRoot: evil, branchName: 'x', members, linkedRootEntries: ['../x', 'ok'] }) })
    manifest([member('../evil', evil), member(evil, source), member('api', evil), member('api', source), member('own', source)])
    const tf = taskFolders.read(root)!
    expect([tf.members, tf.linked_root_entries, tf.task_root]).toEqual([[], ['ok'], root])
    expect(['a/../b', '/a', 'C:/a', '', 'a//b'].map(safeRel)).toEqual([null, null, null, null, null])
    // A worktree of the project's own repository passes, at its place under this folder.
    git(source, 'worktree', 'add', '-q', '-b', 'x', path.join(root, 'wt'))
    manifest([member('wt', source)])
    expect(taskFolders.read(root)!.members.map((m) => m.checkout_path)).toEqual([path.join(root, 'wt')])
    // Not one whose repository points to another checkout.
    fs.cpSync(path.join(root, 'wt'), path.join(root, 'copy'), { recursive: true })
    manifest([member('copy', source)])
    expect(taskFolders.read(root)).toMatchObject({ members: [], unverified: ['copy'] })
    const link = path.join(tempDir(), 'link')
    fs.symlinkSync(root, link, 'junction')
    expect(taskFolders.isTaskFolder(link)).toBe(false)
  })

  it('pushes one member', async () => {
    const project = makeProject()
    const origin = tempDir()
    git(origin, 'init', '-q', '--bare', '-b', 'main')
    git(path.join(project, 'api'), 'remote', 'add', 'origin', origin)
    const member = api(await taskFolders.create(request(project)))
    commit(member.checkout_path, 'add new', { 'new.txt': 'n\n' })
    await taskFolders.pushMember(member)
    expect(git(member.checkout_path, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/checkout-flow')
    const next = commit(member.checkout_path, 'more', { 'more.txt': '' })
    await taskFolders.pushMember(member)
    expect(git(origin, 'rev-parse', 'checkout-flow')).toBe(next)
    git(member.checkout_path, 'checkout', '-q', '--detach')
    await expect(taskFolders.pushMember(member)).rejects.toThrow('cannot push a detached HEAD')
  })
})

describe('deleting a task folder', () => {
  it('leaves the project, and the branches with commits merged nowhere', async () => {
    const project = makeProject()
    workspace_trust.setTrusted(project, true)
    const tf = await taskFolders.create(request(project))
    commit(api(tf).checkout_path, 'only here', { 'new.txt': '' })
    expect(await worktrees.remove(tf.task_root, tf.task_root, { } as never, false, true)).toEqual({ branch_kept: 'api: checkout-flow' })
    expect(fs.existsSync(tf.task_root)).toBe(false)
    expect(branchesOf(path.join(project, 'services/web'))).toEqual(['main'])
    expect([read(project, 'AGENTS.md'), read(project, 'docs/a.md')]).toEqual(['shared\n', 'a\n'])
    expect(taskFolders.list(project)).toEqual([])
  })

  // G5
  it('checks every member before it touches the first', async () => {
    const project = makeProject()
    workspace_trust.setTrusted(project, true)
    const tf = await taskFolders.create(request(project))
    const web = tf.members[1]!
    const whole = (): boolean => tf.members.every((m) => fs.existsSync(path.join(m.checkout_path, 'README.md'))) && fs.existsSync(path.join(tf.task_root, MANIFEST))
    write(web.checkout_path, { 'new.txt': 'n\n' })
    await expect(taskFolders.remove(tf.task_root, false)).rejects.toThrow('it has uncommitted changes')
    expect((await taskFolders.inspectRemoval(tf)).dirty).toEqual(['services/web/new.txt'])
    fs.rmSync(path.join(web.checkout_path, 'new.txt'))

    // The last member lost its `.git`: what is in it is not known.
    const dotGit = path.join(web.checkout_path, '.git')
    const link = fs.readFileSync(dotGit)
    fs.rmSync(dotGit)
    for (const known of [tf, taskFolders.read(tf.task_root)!]) expect((await taskFolders.inspectRemoval(known)).unchecked).toMatch(/^services\/web: /)
    await expect(taskFolders.remove(tf.task_root, false)).rejects.toThrow(/^could not check it for uncommitted changes \(services\/web: /)
    expect(whole()).toBe(true)
    fs.writeFileSync(dotGit, link)

    // A file someone put beside the repositories is in none of them.
    write(tf.task_root, { 'services/plan.md': 'mine' })
    expect((await taskFolders.inspectRemoval(tf)).dirty).toEqual(['services/plan.md'])
    await expect(taskFolders.remove(tf.task_root, false)).rejects.toThrow('it has uncommitted changes')
    expect(whole()).toBe(true)
    fs.rmSync(path.join(tf.task_root, 'services/plan.md'))

    // A member that is gone already is in nobody's way.
    git(path.join(project, 'api'), 'worktree', 'remove', api(tf).checkout_path)
    expect(await taskFolders.remove(tf.task_root, false)).toEqual({ branches_kept: [] })
    expect(fs.existsSync(tf.task_root)).toBe(false)
  })

  it('goes on once the user forces it, and never through a link', async () => {
    const project = makeProject()
    workspace_trust.setTrusted(project, true)
    const tf = await taskFolders.create(request(project))
    write(api(tf).checkout_path, { 'new.txt': 'n\n' })
    fs.rmSync(path.join(tf.members[1]!.checkout_path, '.git'))
    await taskFolders.remove(tf.task_root, true)
    expect(fs.existsSync(tf.task_root)).toBe(false)
    expect(read(project, 'docs/a.md')).toBe('a\n')
    await expect(taskFolders.remove(project, true)).rejects.toThrow('is not a task folder')
  })
})
