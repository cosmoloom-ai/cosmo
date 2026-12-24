/**
 * Snapshots of a workspace's files, for rewinding a session with its files.
 *
 * Before each prompt of a session the working tree is recorded as a git commit no branch points at, under
 * `refs/cosmo/checkpoints/<session>/<prompt>`. The files go through a temporary index, so the user's own index and staged changes
 * are never touched. Ignored files are left out, and so is Cosmo's own `.cosmo`.
 *
 * A restore undoes every change since that prompt in the session's folder, the agent's and the user's alike; the files as they were
 * just before are recorded first, under `undo-<time>`, so that it can be taken back.
 */
import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isCosmoState } from './git'
import { allButCosmo } from './git/read'
import { LOCAL_LIMIT } from './git_ops'
import { t } from './i18n'
import { run as runProgram } from './process'
import { reason } from './util/paths'

/** Where a session's refs go. */
const refsOf = (run: string): string => `refs/cosmo/checkpoints/${run.replace(/[^A-Za-z0-9_-]/gu, '_')}`

/** The ref of the snapshot taken before prompt `seq` of session `run`. */
export const refName = (run: string, seq: number): string => `${refsOf(run)}/${seq}`

/** A new ref for the files as they were just before a rewind of session `run`. */
export const undoRefName = (run: string): string => `${refsOf(run)}/undo-${Date.now()}`

/** A snapshot is not the user's commit: its author is Cosmo. */
const AUTHOR = { GIT_AUTHOR_NAME: 'Cosmo', GIT_AUTHOR_EMAIL: 'cosmo@localhost', GIT_COMMITTER_NAME: 'Cosmo', GIT_COMMITTER_EMAIL: 'cosmo@localhost' }

/** Snapshots are taken by Cosmo itself: they start none of the repository's hooks and file system monitors. */
const CONFIG = ['core.quotepath=false', 'core.fsmonitor=false', `core.hooksPath=${os.devNull}`].flatMap((setting) => ['-c', setting])

const git = (cwd: string, args: string[], { index, input }: { index?: string; input?: string } = {}): Promise<string> =>
  runProgram('git', [...CONFIG, ...args], { cwd, input, limit: LOCAL_LIMIT, env: index ? { ...AUTHOR, GIT_INDEX_FILE: index } : AUTHOR })

interface Repository {
  top: string
  /** The folder asked about, from the top (`app/`); empty at the top. */
  scope: string
  index: string
  /** Null before the first commit. */
  head: string | null
}

async function repositoryOf(cwd: string): Promise<Repository> {
  const out = await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--show-prefix', '--git-path', 'index', '--revs-only', 'HEAD'])
  const [top = '', scope = '', index = '', head] = out.split(/\r?\n/)
  return { top, scope, index, head: head || null }
}

async function withTemporaryIndex<T>(use: (index: string) => Promise<T>): Promise<T> {
  const index = path.join(os.tmpdir(), `cosmo-checkpoint-${randomUUID()}.index`)
  try {
    return await use(index)
  } finally {
    await Promise.all([index, `${index}.lock`].map((file) => fsp.rm(file, { force: true })))
  }
}

/** With its time: git reads a file again that was written in the same second as the index, and takes it for unchanged when the index is newer. */
async function copyIndex(from: string, to: string): Promise<void> {
  const { atime, mtimeMs } = await fsp.stat(from)
  await fsp.copyFile(from, to)
  await fsp.utimes(to, atime, new Date(Math.floor(mtimeMs)))
}

/** The working tree as a tree object. */
const snapshot = ({ top, index: usersIndex, head }: Repository): Promise<string> =>
  withTemporaryIndex(async (index) => {
    // From a copy of the user's index, only files changed since it was written are read again.
    const seeded = await copyIndex(usersIndex, index).then(
      () => true,
      () => false
    )
    if (!seeded) await git(top, ['read-tree', head ?? '--empty'], { index })
    await git(top, ['add', '-A', ...(await allButCosmo(top))], { index })
    return (await git(top, ['write-tree'], { index })).trim()
  })

/** Keep `tree` as a commit (a child of `HEAD`). */
const commitOf = async ({ top, head }: Repository, tree: string, message: string): Promise<string> =>
  (await git(top, ['commit-tree', tree, '-m', message, ...(head ? ['-p', head] : [])])).trim()

/** Record the working tree of `cwd`'s repository under `ref`; returns the snapshot's commit. */
export async function capture(cwd: string, ref: string): Promise<string> {
  const repository = await repositoryOf(cwd)
  const commit = await commitOf(repository, await snapshot(repository), 'Cosmo checkpoint')
  await git(repository.top, ['update-ref', ref, commit])
  return commit
}

/** Whether the snapshot `ref` exists in `cwd`'s repository. */
export const exists = (cwd: string, ref: string): Promise<boolean> =>
  git(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then(
    () => true,
    () => false
  )

/** What a restore did. */
export interface Restored {
  /** Files deleted or written back. */
  changed: number
  /** What could not be deleted or written back (everything else was). */
  failed: string[]
  /** The ref holding the files as they were just before; null when nothing had changed. */
  undo: string | null
}

/**
 * Put the files of `cwd` back as they were at `ref`. Only `cwd` and what is under it: the rest of the repository, the user's index
 * and the branch are left alone. The files as they are now are recorded under `undoRef` before anything is touched. One that cannot
 * be deleted or written back does not stop the others: stopping halfway would leave a mix of both times.
 */
export async function restore(cwd: string, ref: string, undoRef: string): Promise<Restored> {
  const repository = await repositoryOf(cwd)
  const { top, scope } = repository
  const wanted = await git(top, ['rev-parse', '--verify', `${ref}^{tree}`]).catch((e: unknown) => {
    throw new Error(`no file snapshot for this message: ${reason(e)}`, { cause: e })
  })
  const now = await snapshot(repository)
  const { added, others } = await difference(top, scope, wanted.trim(), now)
  if (!added.length && !others.length) return { changed: 0, failed: [], undo: null }

  try {
    const commit = await commitOf(repository, now, 'Cosmo: files before a rewind')
    // The empty old value: only as a new ref, never over what another rewind kept.
    await git(top, ['update-ref', undoRef, commit, ''])
  } catch (e) {
    throw new Error(`could not keep the current files before the rewind: ${reason(e)}`, { cause: e })
  }
  return withTemporaryIndex(async (index) => {
    await git(top, ['read-tree', wanted.trim()], { index })
    const done: Restored = { changed: 0, failed: [], undo: undoRef }
    for (const file of added) await deleteFile(top, scope, file, done)
    if (others.length) {
      try {
        // It writes every file it can and names the others.
        await git(top, ['checkout-index', '-f', '-z', '--stdin'], { index, input: `${others.join('\0')}\0` })
        done.changed += others.length
      } catch (e) {
        done.failed.push(reason(e))
      }
    }
    return done
  })
}

/** The files under `scope` that `now` has and `before` had not, and those that changed or went since. */
async function difference(top: string, scope: string, before: string, now: string): Promise<{ added: string[]; others: string[] }> {
  if (before === now) return { added: [], others: [] }
  const out = await git(top, ['diff-tree', '-r', '-z', '--name-status', '--no-renames', before, now, ...(scope ? ['--', `:(literal)${scope}`] : [])])
  const added: string[] = []
  const others: string[] = []
  const entries = out.split('\0')
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const file = entries[i + 1]!
    if (!isCosmoState(file)) (entries[i] === 'A' ? added : others).push(file)
  }
  return { added, others }
}

/** Delete a file, and the folders this leaves empty (never the session's own). */
async function deleteFile(top: string, scope: string, file: string, done: Restored): Promise<void> {
  try {
    await fsp.unlink(path.join(top, file))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') done.failed.push(`${file}: ${reason(e)}`)
    return
  }
  done.changed++
  const root = path.join(top, scope)
  for (let dir = path.dirname(path.join(top, file)); path.relative(root, dir); dir = path.dirname(dir)) {
    try {
      await fsp.rmdir(dir)
    } catch {
      return
    }
  }
}

/** A rewind of the files of a session's folder `cwd` to before prompt `seq` of session `run`, decided now and done by `run()`. */
export class Restore {
  private snapshot: string
  private undo: string
  private done: Promise<Restored> | null = null

  constructor(
    private cwd: string,
    run: string,
    seq: number
  ) {
    this.snapshot = refName(run, seq)
    this.undo = undoRefName(run)
  }

  /** Once, however often it is asked for. */
  run(): Promise<Restored> {
    return (this.done ??= restore(this.cwd, this.snapshot, this.undo))
  }
}

/** Files were not rewound: other sessions (their titles) work in the folder or around it, and would lose their changes too. */
export class InUse extends Error {
  readonly kind = 'in_use'

  constructor(readonly titles: string[]) {
    super(`${t('rewind.others_working')}: ${titles.join(', ')}`)
    this.name = 'InUse'
  }
}

/** Delete every snapshot of session `run`, when the session is removed. */
export async function forget(cwd: string, run: string): Promise<void> {
  try {
    const input = await git(cwd, ['for-each-ref', '--format=delete %(refname)', `${refsOf(run)}/`])
    if (input.trim()) await git(cwd, ['update-ref', '--stdin'], { input })
  } catch {
    // Not a repository any more: its refs went with it.
  }
}
