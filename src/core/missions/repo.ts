import fs from 'node:fs'
import { AppConfig } from '../config'
import { checkoutState, currentBranch, isCosmoState, userAsked } from '../git'
import { isConflict, operation, run as git } from '../git_ops'
import { t, tf } from '../i18n'
import { capture, RunError } from '../process'
import { shellCommand } from '../plugins/command'
import * as project_env from '../project_env'
import { commitAll, normalizeBaseRef } from '../source_control'
import type { Store } from '../store'
import { inside, reason } from '../util/paths'
import { setupEnv, worktreeConfig } from '../worktree_setup'
import * as worktrees from '../worktrees'
import type { CheckResult, Mission } from './mission'

/**
 * Where Cosmo itself works on a mission: it commits what an agent forgot, runs the checks, and merges into the mission's branch in a
 * worktree of its own. The user said yes to the plan, so git may be used here without asking again.
 */

type Place = { root: string; store: Store }

/** Longest one check may take; one that hangs has failed. */
const CHECK_MS = 20 * 60_000
/** The end of a check's output that an agent gets: the errors are there. */
const OUTPUT = 6000

/** Runs every check, also after one that failed: the agent hears of all that is wrong at once. */
export async function runChecks(root: string, cwd: string, commands: readonly string[], signal: AbortSignal): Promise<CheckResult[]> {
  const env = Object.fromEntries([...(await project_env.resolve(root)), ...setupEnv(root, cwd), ['CI', '1']])
  const results: CheckResult[] = []
  for (const command of commands) results.push(await runCheck(command, cwd, env, signal))
  return results
}

async function runCheck(command: string, cwd: string, env: Record<string, string>, signal: AbortSignal): Promise<CheckResult> {
  try {
    const { code, stdout, stderr } = await capture(...shellCommand(command), { cwd, env, limit: CHECK_MS, tail: OUTPUT, signal })
    const output = [stdout, stderr].map((text) => text.trim()).filter(Boolean).join('\n').slice(-OUTPUT)
    return { command, ok: code === 0, output: output || (code === 0 ? '' : `exit ${code}`) }
  } catch (e) {
    signal.throwIfAborted()
    return { command, ok: false, output: e instanceof RunError && e.kind === 'timed_out' ? `It did not end within ${CHECK_MS / 60_000} minutes.` : reason(e) }
  }
}

/** Commits what the agent left uncommitted; what it did not commit would be missing in the merge. Says what is in the way, if something is. */
export async function keepWork(cwd: string, title: string): Promise<CheckResult | null> {
  try {
    const { changes } = await userAsked(() => checkoutState(cwd))
    if (changes.some((change) => !isCosmoState(change.path))) await commitAll(cwd, title)
    return null
  } catch (e) {
    return { command: 'git commit', ok: false, output: reason(e) }
  }
}

/** Whether a branch has commits the mission's branch does not have. */
export const hasWork = async (cwd: string, branch: string): Promise<boolean> => (await userAsked(() => git(cwd, ['rev-list', '--count', `${branch}..HEAD`]))).trim() !== '0'

/** Makes the mission's branch and the worktree it is merged in. */
export async function openBranch({ root, store }: Place, config: AppConfig, mission: Pick<Mission, 'branch' | 'base'>): Promise<string> {
  return userAsked(async () => {
    const existing = await worktrees.findBranch(root, mission.branch)
    if (existing && fs.existsSync(existing.path)) return existing.path
    return worktrees.create(root, AppConfig.worktreeBase(config), mission.branch, mission.base || null, worktreeConfig(store), () => {})
  })
}

export type MergeResult = { ok: true } | { ok: false; why: string }

/**
 * Merges `branch` into the mission's branch in its worktree `place` and runs `checks` on the result: the work of two agents can each be right
 * and still be wrong together. When something does not fit, the mission's branch is as it was. Done twice it changes nothing more.
 */
export async function merge(root: string, place: string, branch: string, title: string, checks: readonly string[], signal: AbortSignal): Promise<MergeResult> {
  return userAsked(async () => {
    const theirs = await commitOf(place, branch)
    // A crash may have left it half done: in the middle of the merge, or while its checks ran.
    if (operation(place) === 'merge') await git(place, ['merge', '--abort'])
    const [ours, merged] = await parents(place, 'HEAD')
    const again = merged === theirs
    if (!again && (await isChanged(place))) throw new Error(`there are changes nobody committed in ${place}`)
    const before = again ? ours! : await commitOf(place, 'HEAD')
    const back = async (why: string): Promise<MergeResult> => {
      await git(place, ['reset', '--hard', '--quiet', before])
      return { ok: false, why }
    }
    if (!again) {
      try {
        await git(place, ['merge', '--no-ff', '--no-edit', '-m', title, theirs])
      } catch (e) {
        const files = (await checkoutState(place)).changes.filter((change) => isConflict(change.code)).map((change) => change.path)
        return back(files.length > 0 ? `Conflicts in:\n${files.map((file) => `- ${file}`).join('\n')}` : reason(e))
      }
    }
    // Nothing else was merged meanwhile: these are the files that were checked already.
    if ((await commitOf(place, 'HEAD^{tree}')) === (await commitOf(place, `${theirs}^{tree}`))) return { ok: true }
    const failed = (await runChecks(root, worktrees.projectIn(root, place), checks, signal)).filter((result) => !result.ok)
    if (failed.length > 0) return back(`Merged without conflicts, but these checks fail then:\n\n${failed.map(({ command, output }) => `$ ${command}\n${output}`).join('\n\n')}`)
    // Checks may write files, too.
    await git(place, ['reset', '--hard', '--quiet'])
    return { ok: true }
  })
}

const isChanged = async (cwd: string): Promise<boolean> => (await checkoutState(cwd)).changes.some((change) => change.code !== '??' && !isCosmoState(change.path))
const commitOf = async (cwd: string, rev: string): Promise<string> => (await git(cwd, ['rev-parse', '--verify', '--end-of-options', rev])).trim()
const parents = async (cwd: string, rev: string): Promise<string[]> => (await git(cwd, ['rev-list', '--parents', '-n', '1', rev])).trim().split(' ').slice(1)

/** Takes a worktree of the mission away. Its branch stays: the work is on it. `force`: also with changes nobody committed. */
export async function clear({ root, store }: Place, cwd: string, force: boolean): Promise<void> {
  if (!fs.existsSync(cwd)) return
  await userAsked(async () => {
    // An agent that got no worktree worked in the project's own folder: nothing of that goes.
    const tree = (await worktrees.list(root)).find((one) => !one.is_main && inside(cwd, one.path))
    if (tree) await worktrees.remove(root, tree.path, worktreeConfig(store), force, false)
  })
}

/** Brings the mission's branch into the one it started from, where that is checked out; what is there stays when it does not fit. */
export async function deliver(root: string, mission: Pick<Mission, 'branch' | 'base' | 'title'>): Promise<void> {
  await userAsked(async () => {
    // One that began from the host's branch goes into the branch of that name here.
    const into = normalizeBaseRef(mission.base)
    if (![mission.base, into].includes((await currentBranch(root)) ?? '')) throw new Error(tf('mission.deliver_where', { branch: into }))
    if (await isChanged(root)) throw new Error(t('mission.deliver_changes'))
    try {
      await git(root, ['merge', '--no-ff', '--no-edit', '-m', mission.title, mission.branch])
    } catch (e) {
      await git(root, ['merge', '--abort']).catch(() => {})
      throw e
    }
  })
}
