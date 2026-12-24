import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { commitFact, distance } from '../commit_facts'
import { type CheckoutState, checkoutState, inside, isCosmoState, linesOf, repository } from '../git'
import { ghJson } from '../gh/run'
import { listAt, numAt, strAt } from '../gh/shape'
import { ShellEntry } from '../shells/shell'
import { logDebug, type Store, tryReadJson } from '../store'
import { mapLimit } from '../util/async'
import { list as listOf } from '../util/fields'
import { reason } from '../util/paths'
import { displayName, load as loadMeta, type MetaFile } from '../worktree_meta'
import { worktreeConfig, type WorktreeConfig } from '../worktree_setup'
import { sizeOf } from '../worktree_setup/files'
import { list, type WorktreeInfo } from '../worktrees'
import { type Base, baseOf } from '../worktrees/status'
import type { Blocker, Candidate, Reason } from './decide'

/** What git says about a worktree. */
export interface GitState {
  /** Nothing is uncommitted; null: git could not tell. */
  clean: boolean | null
  dirty: number
  /** Commits the base does not have; null: no base. */
  ahead_of_base: number | null
  /** All it changed is in the base: merged, or squashed or rebased in. */
  landed: boolean
  /** The present commit was made in this worktree. Once merged as it is, only this tells it from a worktree where nothing was done. */
  made_here: boolean
  /** Commits the upstream does not have; null: no upstream. */
  unpushed: number | null
  /** Ignored files and folders (`.env`, `node_modules/`…). */
  ignored: string[]
  /** The merged pull request whose head is the present commit. */
  merged_pr: number | null
}

/** A merged pull request. */
export interface MergedPr {
  number: number
  branch: string
  /** Its last commit. */
  head: string
}

/** What the app knows and git does not. */
export interface Live {
  /** Folders of running agents, and of terminals the project's list does not have. */
  agents: string[]
  terminals: string[]
  /** The worktree on screen. */
  active: string | null
  /** When sessions last did something, Unix seconds. */
  activity: [folder: string, at: number][]
  /** Open pull requests by local branch. */
  open_prs: Map<string, number>
  merged_prs: MergedPr[]
}

export const Live = {
  default: (): Live => ({ agents: [], terminals: [], active: null, activity: [], open_prs: new Map(), merged_prs: [] })
}

/** The repository's merged pull requests, the latest ones; none when GitHub cannot be asked. */
export async function mergedPrs(root: string): Promise<MergedPr[]> {
  try {
    return readMergedPrs(await ghJson(root, ['pr', 'list', '--state', 'merged', '--limit', '100', '--json', 'number,headRefName,headRefOid']))
  } catch (e) {
    logDebug(`no merged pull requests of ${root}: ${reason(e)}`)
    return []
  }
}

export const readMergedPrs = (raw: unknown): MergedPr[] =>
  listAt({ raw }, 'raw').map((pr) => ({ number: numAt(pr, 'number'), branch: strAt(pr, 'headRefName'), head: strAt(pr, 'headRefOid') }))

/** What cleanup asks about the worktrees of one repository. */
interface Place {
  root: string
  items: WorktreeInfo[]
  base: Base
  meta: MetaFile
  cfg: WorktreeConfig
  live: Live
  /** Folders with a terminal: one whose shell sleeps comes back there. */
  terminals: string[]
}

const TERMINALS = 'runs/terminals.json'

/** Read each time: a terminal may have opened since the last look. A list that cannot be read stops the look, and nothing is removed. */
export const terminalsOf = (store: Store): string[] => tryReadJson(store.path(TERMINALS), (raw) => listOf(raw, ShellEntry.from)).flatMap((entry) => (entry ? [entry.cwd] : []))

async function placeOf(root: string, store: Store, live: Live): Promise<Place | null> {
  const repo = repository(root)
  if (!repo) return null
  const items = await list(root)
  return { root, items, base: await baseOf(repo, items[0]!), meta: loadMeta(store), cfg: worktreeConfig(store), live, terminals: [...live.terminals, ...terminalsOf(store)] }
}

/** Every worktree of the repository at `root`. */
export async function scan(root: string, store: Store, live: Live, measure: boolean): Promise<Candidate[]> {
  const place = await placeOf(root, store, live)
  return place ? mapLimit(place.items, 4, (w) => candidate(place, w, measure)) : []
}

/** One worktree looked at again; null when it is gone. */
export async function lookAgain(root: string, store: Store, live: Live, folder: string): Promise<Candidate | null> {
  const place = await placeOf(root, store, live)
  const w = place?.items.find((item) => item.path === folder)
  return place && w ? candidate(place, w, false) : null
}

async function candidate({ root, base, meta, cfg, live, terminals }: Place, w: WorktreeInfo, measure: boolean): Promise<Candidate> {
  const about = meta.get(w.path)
  const here = (folder: string): boolean => inside(folder, w.path)
  const open_pr = (w.branch !== null && live.open_prs.get(w.branch)) || null
  const present = !w.prunable && fs.existsSync(w.path)
  const { git, found } = present ? await gitState(w, base, live.merged_prs) : { git: UNKNOWN, found: ['git_status_error' as const] }
  const facts: [boolean, Blocker][] = [
    [w.is_main, 'main_worktree'],
    [w.locked, 'locked'],
    [about.pinned, 'pinned'],
    [live.active !== null && here(live.active), 'active_workspace'],
    [live.agents.some(here), 'live_agent'],
    [terminals.some(here), 'running_terminal'],
    [cfg.archive.length > 0, 'archive_script'],
    [open_pr !== null, 'open_pr']
  ]
  const sessions = live.activity.filter(([folder]) => here(folder)).map(([, at]) => at)
  return {
    root,
    path: w.path,
    name: displayName(about, w.branch, w.path),
    branch: w.branch,
    is_main: w.is_main,
    status: about.status,
    reasons: contentReasons(git),
    blockers: [...facts.filter(([holds]) => holds).map(([, blocker]) => blocker), ...found],
    last_activity: Math.max(about.focused_at, about.comment_at, await gitActivity(w.path), ...sessions),
    git,
    size: measure && present ? await sizeAt(w.path) : null,
    open_pr
  }
}

/** The rules on content a worktree meets; none without a base. */
export function contentReasons({ ahead_of_base, landed, made_here, merged_pr }: GitState): Reason[] {
  if (ahead_of_base === null) return []
  if (merged_pr !== null || (landed && (ahead_of_base > 0 || made_here))) return ['merged']
  return ahead_of_base === 0 ? ['unchanged'] : []
}

const UNKNOWN: GitState = { clean: null, dirty: 0, ahead_of_base: null, landed: false, made_here: false, unpushed: null, ignored: [], merged_pr: null }

/** A worktree against its base and its upstream, and what in it stands in the way. */
async function gitState(w: WorktreeInfo, base: Base, merged: MergedPr[]): Promise<{ git: GitState; found: Blocker[] }> {
  let state: CheckoutState
  try {
    state = await checkoutState(w.path, { untracked: 'normal', ignored: true })
  } catch {
    return { git: UNKNOWN, found: ['git_status_error'] }
  }
  const { head, ahead: unpushed } = state
  const files = state.changes.filter((c) => !isCosmoState(c.path))
  const ignored = files.filter((c) => c.code === '!!').map((c) => c.path)
  const dirty = files.length - ignored.length
  const ahead_of_base = base.commit && head ? await distance(w.path, base.commit, head).then((d) => d.ahead, () => null) : null
  const landed = ahead_of_base === 0 || (ahead_of_base !== null && (await isInBase(w.path, base.commit!, head!)))
  const made_here = ahead_of_base === 0 && (await isMadeHere(w.path, head!))
  const merged_pr = merged.find((pr) => pr.head === head && (pr.branch === w.branch || w.branch === `pr-${pr.number}`))?.number ?? null
  // Without an upstream: commits beyond the base that neither landed there nor were a merged pull request.
  const onlyHere = unpushed === null ? (ahead_of_base ?? 0) > 0 && !landed && merged_pr === null : unpushed > 0
  const facts: [boolean, Blocker][] = [
    [dirty > 0, 'dirty_files'],
    [ignored.length > 0, 'ignored_files'],
    [ahead_of_base === null, 'unknown_base'],
    [onlyHere, 'unpushed_commits']
  ]
  return {
    git: { clean: dirty === 0, dirty, ahead_of_base, landed, made_here, unpushed, ignored, merged_pr },
    found: facts.filter(([holds]) => holds).map(([, blocker]) => blocker)
  }
}

/** Merging `head` into `base` would change nothing: its changes came in squashed or rebased. */
async function isInBase(dir: string, base: string, head: string): Promise<boolean> {
  // Prints the merged tree's id first; fails on a conflict.
  const [merged, tree] = await Promise.all([commitFact(dir, 'merge-tree', '--write-tree', base, head), commitFact(dir, 'rev-parse', `${base}^{tree}`)]).catch(() => ['', ''])
  return merged !== '' && merged.split('\n', 1)[0] === tree.trim()
}

/** What git writes down when a commit is made, and not when a branch only moves to one. */
const MADE = /^(commit|cherry-pick|rebase \((pick|reword|squash|fixup|continue)\))/

/** Whether `head` was made in the worktree, by what git wrote down about it. */
async function isMadeHere(dir: string, head: string): Promise<boolean> {
  const gitDir = repository(dir)?.git_dir
  const steps = gitDir ? await fsp.readFile(path.join(gitDir, 'logs/HEAD'), 'utf8').catch(() => '') : ''
  // `<before> <after> <who> <when>\t<what>`
  return linesOf(steps).some((step) => step.split(' ', 2)[1] === head && MADE.test(step.slice(step.indexOf('\t') + 1)))
}

/** When git last saw the worktree used (staging, a commit, a checkout), Unix seconds. */
async function gitActivity(folder: string): Promise<number> {
  const gitDir = repository(folder)?.git_dir
  if (!gitDir) return 0
  const times = await Promise.all(['index', 'HEAD', 'logs/HEAD'].map((name) => fsp.stat(path.join(gitDir, name)).then((s) => s.mtimeMs, () => 0)))
  return Math.floor(Math.max(...times) / 1000)
}

/** Files counted at most. */
const MEASURED = { entries: 250_000, bytes: Number.MAX_SAFE_INTEGER }

/** Bytes on disk. */
export const sizeAt = async (folder: string): Promise<number> => (await sizeOf(folder, MEASURED)).bytes
