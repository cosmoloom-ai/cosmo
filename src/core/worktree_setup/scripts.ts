import path from 'node:path'
import { repository } from '../git'
import { shellCommand } from '../plugins/command'
import { type Env, run, RunError } from '../process'
import * as projectEnv from '../project_env'
import { reason } from '../util/paths'
import type { WorktreeConfig } from './config'
import { linkAndCopy } from './files'

/** Environment of setup and archive scripts: Cosmo's names, and the ones scripts written for other worktree tools expect. */
export function setupEnv(root: string, worktree: string): [name: string, value: string][] {
  const name = path.basename(repository(worktree)?.top ?? worktree)
  return [
    ['COSMO_ROOT_PATH', root],
    ['COSMO_WORKTREE_PATH', worktree],
    ['COSMO_WORKSPACE_NAME', name],
    ['CONDUCTOR_ROOT_PATH', root],
    ['CONDUCTOR_WORKSPACE_PATH', worktree],
    ['CONDUCTOR_WORKSPACE_NAME', name],
    ['GHOSTX_ROOT_PATH', root]
  ]
}

/** Longest a script may take: an install in a large repository takes many minutes, one that hangs must end some time. */
const LIMIT_MINUTES = 30

/** Run one command line in `cwd`; `line` gets what it prints, as it comes. Returns whether it succeeded. */
async function runScript(command: string, cwd: string, env: Env, line: (text: string) => void): Promise<boolean> {
  try {
    await run(...shellCommand(command), { cwd, env, line, tail: 0, limit: LIMIT_MINUTES * 60_000 })
    return true
  } catch (e) {
    line(`✕ failed: ${command}: ${whyFailed(e)}`)
    return false
  }
}

function whyFailed(e: unknown): string {
  if (!(e instanceof RunError)) return reason(e)
  if (e.kind === 'timed_out') return `timed out after ${LIMIT_MINUTES} minutes`
  if (e.kind === 'failed') return e.code === null ? 'stopped' : `exit ${e.code}`
  return e.message
}

/** Run scripts in `worktree`, one after another; the first that fails stops the rest. `line` gets their output. */
export async function runScripts(root: string, worktree: string, commands: string[], line: (text: string) => void): Promise<boolean> {
  if (!commands.length) return true
  // The project's own variables and secrets, then Cosmo's.
  const env = Object.fromEntries([...(await projectEnv.resolve(root)), ...setupEnv(root, worktree)])
  for (const command of commands) {
    line(`$ ${command}`)
    if (!(await runScript(command, worktree, env, line))) return false
  }
  return true
}

/** Make a new worktree ready: link and copy files, run the setup scripts. Returns whether these succeeded. */
export async function prepareWorktree(root: string, worktree: string, cfg: WorktreeConfig, line: (text: string) => void): Promise<boolean> {
  await linkAndCopy(root, worktree, cfg, line)
  return runScripts(root, worktree, cfg.setup, line)
}
