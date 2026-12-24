import fsp from 'node:fs/promises'
import path from 'node:path'
import { exportJson } from '../../core/attribution'
import * as checkpoints from '../../core/checkpoints'
import { samePath, userAsked } from '../../core/git'
import { linesOf, readBounded } from '../../core/git/read'
import { conflictLabel, discard, isConflict, Operation, run as git, stage, unstage } from '../../core/git_ops'
import { type Choice, markResolved, resolveFile } from '../../core/merge_conflicts'
import { readFile } from '../../core/git'
import * as notes from '../../core/review_notes'
import type { Note } from '../../core/review_notes'
import { commitFiles } from '../../core/review/commit'
import { applyPatch, partOf } from '../../core/review/patch'
import { keeping, type Restored } from '../../core/review/keep'
import { fixCommitFailurePrompt, resolveConflictsPrompt } from '../../core/sc_ai'
import { cleanCommitMessage, CommitFailure, commitMessagePrompt } from '../../core/source_control'
import type { Changes, ChangesKey, Checkout, Committed, Counts, DiffKey, FileDiff, InnerRepository, Picked, Together } from '../../shared/review'
import type { App } from '../app'
import { draft } from '../git/drafts'
import { movedOn } from '../git/diffs'
import { changedRepositories, repositoriesIn } from '../git/repositories'
import { commitTogether, pullsTogether, pushTogether } from '../git/together'
import { tellAgent } from '../git/tell'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** Lists of tasks show counts of many folders at once: while agents write, each is read again at most this often. */
const COUNTS_MS = 2000

/** The changes of a checkout: looking at them, choosing what goes into a commit, throwing away, notes for the agent. */
export const reviewFeature = (app: App) => {
  const { git: repo } = app
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const topOf = ({ root, cwd }: Checkout): string => (app.workspaces.get(root), repo.checkouts.top(cwd))
  /** Files thrown away can be brought back: the id for the message's Undo. */
  const undoable = (at: Checkout, back: () => Promise<Restored>): string => repo.undo.add(async () => {
    const { left } = await back()
    repo.checkouts.changed(at.cwd)
    if (left.length > 0) throw new Error(text('review.undo_left', { files: left.join(', ') }))
  })
  /** Does something to a checkout, and tells those who show it, also when it failed halfway. */
  const changing = async <T>(at: Checkout, change: (top: string) => Promise<T>): Promise<T> => {
    try {
      return await change(topOf(at))
    } finally {
      repo.checkouts.changed(at.cwd)
    }
  }
  const watchCheckout = ({ root, cwd }: Checkout, changed: () => void): (() => void) => {
    const top = repo.checkouts.top(cwd)
    const stops = [
      repo.checkouts.follow(cwd, changed),
      repo.pulls.follow(top, changed),
      // Who changed what is told by the chats.
      app.sessions.on('change', (event) => event.root === root && changed()),
      app.workspaces.on('change', changed)
    ]
    return () => stops.forEach((stop) => stop())
  }
  /** Follows a folder, and the repositories in it when it is none itself. */
  const watchCounts = ({ root, cwd }: Checkout, changed: () => void): (() => void) => {
    let timer: NodeJS.Timeout | null = null
    let gone = false
    const later = (): void => void (timer ??= setTimeout(() => ((timer = null), changed()), COUNTS_MS))
    // What the user did shows at once; it comes without paths.
    const follow = (folder: string): (() => void) => repo.checkouts.follow(folder, (paths) => (paths.length === 0 ? changed() : later()))
    const stops = [follow(cwd)]
    void repositoriesIn(app.workspaces.get(root).root, cwd).then((inner) => {
      if (!gone) stops.push(...inner.map(({ path }) => follow(path)))
    })
    return () => {
      gone = true
      stops.forEach((stop) => stop())
      if (timer) clearTimeout(timer)
    }
  }

  return {
    call: {
      stage: (at: Checkout, files: string[]) => changing(at, (top) => stage(top, files)),
      unstage: (at: Checkout, files: string[]) => changing(at, (top) => unstage(top, files)),
      /** Throws the changes of files away; the id to undo it with. */
      discard: (at: Checkout, files: string[]): Promise<string> =>
        changing(at, async (top) => undoable(at, await keeping(top, files, async () => {
          for (const file of files) await discard(top, file)
        }))),
      /** Stages, takes back or throws away only the picked lines of a diff; the id to undo throwing away with. */
      applyLines: (key: DiffKey, stamp: string, picked: Picked, to: 'stage' | 'unstage' | 'discard'): Promise<string | null> =>
        changing(key, async (top) => {
          const part = partOf(await userAsked(() => repo.diffs.patch(key, stamp)), picked, to !== 'stage')
          if (part === null) throw movedOn()
          if (to !== 'discard') return applyPatch(top, part, 'index', to === 'unstage').then(() => null)
          return undoable(key, await keeping(top, [key.path], () => applyPatch(top, part, 'files', true)))
        }),

      /** Commits what the button said: what is staged, else all, or a session's own files in a shared folder. */
      commit: (at: Checkout, run: string | null, message: string): Promise<Committed> =>
        repo.once([topOf(at), 'commit', run, message], () => repo.inTurn(topOf(at), () => changing(at, async (top) => {
          const { only } = await userAsked(() => repo.changes.plan(at, run))
          const made = await commitFiles(top, message, only).catch((e: unknown) => {
            throw e instanceof CommitFailure ? Object.assign(new Error(e.summary), { kind: 'commit_failed', data: { output: e.output, message } }) : e
          })
          const { undo } = made
          return { hash: made.hash, subject: made.subject, files: made.files, undo: undo && repo.undo.add(() => changing(at, undo)) }
        }))),
      /** Commits with one message, or pushes, in the picked repositories of a folder that holds several. */
      commitAll: (at: Checkout, picked: string[], message: string): Promise<Together> => repo.once([at.cwd, 'commit all', picked, message], () => commitTogether(repo, at, picked, message)),
      pushAll: (at: Checkout, picked: string[]): Promise<Together> => repo.once([at.cwd, 'push all', picked], () => pushTogether(repo, at, picked)),
      pullsOfAll: (at: Checkout) => pullsTogether(repo, at),
      /** A commit message written by an agent. */
      draftMessage: async (at: Checkout): Promise<string> => {
        const top = topOf(at)
        return cleanCommitMessage(await draft(app.settings, at.root, top, 'commitMessage', await commitMessagePrompt(top)))
      },
      undo: (id: string): Promise<void> => repo.undo.run(id),

      /** Takes one side of a conflict (`block` null: of all in the file); false when the file is not the one shown any more. */
      resolve: (at: Checkout, file: string, shown: string, block: number | null, choice: Choice): Promise<boolean> =>
        changing(at, async (top) => resolveFile(path.join(top, safe(file)), shown, block, choice) !== null),
      markResolved: (at: Checkout, file: string) => changing(at, (top) => markResolved(top, file)),
      /** Settles a file one side deleted and the other changed. */
      keepFile: (at: Checkout, file: string, keep: boolean) => changing(at, async (top) => {
        if (!keep) await fsp.rm(path.join(top, safe(file)), { force: true })
        await markResolved(top, file)
      }),

      setViewed: async (at: Checkout, file: string, viewed: boolean): Promise<void> => {
        await repo.viewed.set(storeOf(at.root), topOf(at), safe(file), viewed)
        repo.checkouts.changed(at.cwd)
      },
      /** The files as they were before the user's last message to a session; null when none were kept. */
      lastCheckpoint: async (at: Checkout, run: string): Promise<string | null> => {
        const under = path.posix.dirname(checkpoints.refName(run, 0))
        const refs = linesOf(await readBounded(topOf(at), ['for-each-ref', '--format=%(refname)', `${under}/`]))
        return refs.filter((ref) => /\/\d+$/.test(ref)).sort((a, b) => Number(a.slice(under.length + 1)) - Number(b.slice(under.length + 1))).at(-1) ?? null
      },
      /** Which agent wrote which line of what is not merged yet, as JSON. */
      exportAuthors: async (key: ChangesKey): Promise<string> => {
        const { rows, base } = await repo.changes.changes(key)
        const { lines } = repo.authors.of(key.root, topOf(key))
        const files: [string, FileDiff['lines']][] = []
        for (const row of rows) files.push([row.path, (await repo.diffs.diff({ ...key, part: row.part, path: row.path, old_path: row.old_path, code: row.code })).lines])
        return exportJson(base, files, lines)
      },
      picture: (key: DiffKey, side: 'old' | 'new'): Promise<Uint8Array | null> => repo.diffs.picture(key, side),
      /** The whole file as the diff's new side has it. */
      lines: (key: DiffKey): Promise<string[] | null> => repo.diffs.lines(key),
      /** Starts a repository in the workspace's folder. */
      init: (root: string): Promise<void> => userAsked(async () => {
        await git(app.workspaces.get(root).root, ['init'])
        repo.checkouts.changed(root)
      }),

      addNote(at: Checkout, note: { path: string; start: number | null; line: number; anchor: string; body: string }): Note {
        const made = notes.add(storeOf(at.root), topOf(at), note.path, note.start, note.line, note.anchor, note.body)
        repo.checkouts.changed(at.cwd)
        return made
      },
      setNoteResolved: (at: Checkout, id: string, resolved: boolean) => noted(at, (store, top) => notes.setResolved(store, top, id, resolved)),
      removeNote: (at: Checkout, id: string) => noted(at, (store, top) => notes.remove(store, top, id)),
      clearNotes: (at: Checkout) => noted(at, (store, top) => notes.clear(store, top, true)),
      /** Hands the open notes, where their lines are now, to the session, the agent of the folder, or with `anew` a new one; the session that got them. */
      sendNotes: async (at: Checkout, run: string | null, anew: boolean): Promise<string> => {
        const open = (await notesOf(at)).filter(({ resolved }) => !resolved)
        if (open.length === 0) throw new Error(text('notes.none'))
        const told = tellAgent(repo, { ...at, run, anew, title: text('notes.agent_title'), prompt: `${text('notes.prompt_intro')}\n\n${notes.formatNotes(open)}` })
        noted(at, (store, top) => notes.markSent(store, top, open.map(({ id }) => id)))
        return told
      },

      /** Asks an agent to solve the conflicts that stopped a merge or a rebase; the session that does. */
      askToResolve: async (at: Checkout, run: string | null): Promise<string> => {
        const { top, state, parts } = await userAsked(() => repo.changes.fresh(at))
        if (!state.operation) throw new Error(text('review.nothing_paused'))
        const conflicts = parts.changes.filter(({ code }) => isConflict(code)).map(({ path: file, code }): [string, string] => [file, conflictLabel(code)])
        return tellAgent(repo, { ...at, run, title: text('sc.resolve_title', { op: Operation.label(state.operation) }), action: 'resolveConflicts', prompt: resolveConflictsPrompt(state.operation, top, conflicts) })
      },
      /** Asks an agent to repair what a hook refused. */
      askToFixCommit: async (at: Checkout, run: string | null, message: string, output: string): Promise<string> => {
        const { top, parts } = await userAsked(() => repo.changes.fresh(at))
        const files = parts.changes.filter(({ code }) => code[0] !== ' ' && code[0] !== '?').map(({ path: file, code }) => ({ path: file, status: code.trim(), area: 'staged' }))
        return tellAgent(repo, { ...at, run, title: text('sc.fix_commit_title'), action: 'fixCommitFailure', prompt: fixCommitFailurePrompt(top, message, output, files) })
      }
    },
    live: {
      changes: snapshot<ChangesKey, Changes>((key) => repo.changes.changes(key), watchCheckout),
      /**
       * Files, added and removed lines of a folder (for `run`: of that session, where several share it); of all repositories in it, when
       * it is none itself. Null where git may not run.
       */
      counts: snapshot<Checkout & { run: string | null }, Counts | null>((key) => repo.changes.counts(key).catch(() => null), watchCounts),
      /** The repositories in a folder that is none itself: a task folder, or a project of several. */
      repositories: snapshot<Checkout, InnerRepository[]>(({ root, cwd }) => changedRepositories(app.workspaces.get(root).root, cwd), watchCounts),
      /** One file's diff, as long as it is on screen. */
      diff: snapshot<DiffKey, FileDiff>((key) => repo.diffs.diff(key), (key, changed) => repo.checkouts.follow(key.cwd, (paths) => {
        // Of what else an agent writes, this file knows nothing.
        const isAbout = (file: string): boolean => file === key.path || file === key.old_path || file.startsWith('.git/') || !file.includes('/') || samePath(path.join(key.cwd, file), path.join(key.cwd, key.path))
        if (paths.length === 0 || paths.some(isAbout)) changed()
      })),
      /** A file with conflicts, as it is on disk; null when it is gone or no text. */
      conflicted: snapshot<Checkout & { path: string }, string | null>((at) => readFile(topOf(at), at.path), (at, changed) => repo.checkouts.follow(at.cwd, changed)),
      notes: snapshot<Checkout, Note[]>((at) => notesOf(at), ({ cwd }, changed) => repo.checkouts.follow(cwd, changed))
    }
  }

  function noted(at: Checkout, change: (store: ReturnType<typeof storeOf>, top: string) => void): void {
    change(storeOf(at.root), topOf(at))
    repo.checkouts.changed(at.cwd)
  }

  /** The notes of a checkout, each on the line it is about now. */
  async function notesOf(at: Checkout): Promise<Note[]> {
    const top = topOf(at)
    const all = notes.list(storeOf(at.root), top)
    const files = new Map(await Promise.all([...new Set(all.map((note) => note.path))].map(async (file) => [file, (await readFile(top, file))?.split('\n') ?? null] as const)))
    return all.map((note) => {
      const lines = files.get(note.path)
      return lines && note.line > 0 ? notes.moved(note, lines) : note
    })
  }
}

/** A path from the window, only when it stays inside the checkout. */
function safe(file: string): string {
  if (!file || path.isAbsolute(file) || file.split(/[/\\]/).includes('..')) throw new Error(`bad path: ${file}`)
  return file
}
