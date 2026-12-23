import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AppConfig } from './config'
import { cosmoCli } from './doctor/cosmo_cli'
import { toolRequirements } from './doctor/tools'
import { linesOf, mayRead, readBounded, userAsked } from './git'
import { t, tf } from './i18n'
import { run as runProgram, RunError, which } from './process'
import * as projectEnv from './project_env'
import { AgentKind, detect, resolveCommand } from './providers'
import { Store } from './store'
import { reason } from './util/paths'
import { worktreeConfigAsWritten } from './worktree_setup'

export { cosmoCli }

/**
 * Is everything there that an agent needs in a workspace? git, the tools the repository's own files imply, the agents and
 * their sign-in, the GitHub CLI, the repository's remote, the setup script, its secrets and the `cosmo` command.
 */

const PROBE_MS = 5_000
const NETWORK_MS = 10_000

export type Level = 'pass' | 'warn' | 'fail'

export interface Check {
  group: 'tools' | 'agents' | 'git' | 'github' | 'setup' | 'cosmo'
  /** Stays the same between versions (`tool.git`, `agent.claude_code`…). */
  id: string
  level: Level
  message: string
  /** What to do about a warning or failure. */
  fix: string | null
}

/** Run every check for a workspace (without one: those of the computer), side by side. */
export async function run(root: string | null, config: AppConfig): Promise<Check[]> {
  const workspace = root ? [repository(root), setupScript(root), secrets(root)] : []
  const groups = await Promise.all([git(), root ? tools(root) : [], agents(root, config), github(), ...workspace, cosmo()])
  return groups.flat()
}

/** The worst level in a list. */
export function worst(checks: readonly Check[]): Level {
  const levels = new Set(checks.map((check) => check.level))
  return (['fail', 'warn'] as const).find((level) => levels.has(level)) ?? 'pass'
}

const check =
  (group: Check['group']) =>
  (id: string, level: Level, message: string, fix: string | null = null): Check => ({ group, id, level, message, fix })

/** `git --version` and `gh auth status` read no repository: run where none is, as the user's own question. */
const ask = (program: string, args: string[]): Promise<string> => userAsked(() => runProgram(program, args, { cwd: os.tmpdir(), limit: PROBE_MS }))

async function git(): Promise<Check> {
  const say = check('tools')
  if (!which('git')) return say('tool.git', 'fail', t('doctor.git_missing'), t('doctor.git_fix'))
  const version = await ask('git', ['--version']).catch(() => '')
  return say('tool.git', 'pass', tf('doctor.git_ok', { version: version.trim() }))
}

const tools = (root: string): Check[] =>
  toolRequirements(root).map(({ command, file }) => {
    const words = { cmd: command, why: file }
    return which(command)
      ? check('tools')(`tool.${command}`, 'pass', tf('doctor.tool_ok', words))
      : check('tools')(`tool.${command}`, 'fail', tf('doctor.tool_missing', words), tf('doctor.tool_fix', words))
  })

/** How an agent tells by its exit code whether it is signed in, and how to sign in. */
const SIGN_IN: Partial<Record<AgentKind, { args: string[]; login: string }>> = {
  claude_code: { args: ['auth', 'status'], login: 'claude auth login' },
  codex: { args: ['login', 'status'], login: 'codex login --device-auth' }
}

async function agents(root: string | null, config: AppConfig): Promise<Check[]> {
  const kinds = await detect.installedAgents(config)
  if (!kinds.length) return [check('agents')('agent.cli', 'warn', t('doctor.no_agents'), t('doctor.no_agents_fix'))]
  return Promise.all(kinds.map((kind) => agent(kind, root ?? os.tmpdir(), config)))
}

async function agent(kind: AgentKind, cwd: string, config: AppConfig): Promise<Check> {
  const say = check('agents')
  const [id, name] = [`agent.${kind}`, { agent: AgentKind.label(kind) }]
  const signIn = SIGN_IN[kind]
  try {
    const settings = config.providers.find((p) => p.kind === kind)
    if (signIn && settings) await runProgram(resolveCommand(settings), signIn.args, { cwd, limit: PROBE_MS })
    return say(id, 'pass', tf('doctor.agent_ok', name))
  } catch (e) {
    if (e instanceof RunError && e.kind === 'timed_out') return say(id, 'warn', tf('doctor.agent_unknown', name))
    return say(id, 'warn', tf('doctor.agent_signed_out', name), tf('doctor.run', { cmd: signIn!.login }))
  }
}

async function github(): Promise<Check> {
  const say = check('github')
  if (!which('gh')) return say('github.cli', 'warn', t('doctor.gh_missing'), t('doctor.gh_fix'))
  try {
    await ask('gh', ['auth', 'status'])
    return say('github.cli', 'pass', t('doctor.gh_ok'))
  } catch {
    return say('github.cli', 'warn', t('doctor.gh_signed_out'), tf('doctor.run', { cmd: 'gh auth login' }))
  }
}

async function repository(root: string): Promise<Check[]> {
  const say = check('git')
  if (!which('git')) return []
  if (!fs.existsSync(path.join(root, '.git'))) return [say('git.repo', 'pass', t('doctor.not_repo'))]
  // Its remotes are its own config: read only once it is trusted.
  if (!mayRead(root)) return [say('git.repo', 'warn', t('doctor.not_trusted'), t('doctor.not_trusted_fix'))]
  const remotes = linesOf(await readBounded(root, ['remote'], PROBE_MS).catch(() => ''))
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) return [say('git.remote', 'warn', t('doctor.no_remote'), t('doctor.no_remote_fix'))]
  try {
    await runProgram('git', ['ls-remote', remote, 'HEAD'], { cwd: root, env: { GIT_TERMINAL_PROMPT: '0' }, limit: NETWORK_MS })
    return [say('git.fetch', 'pass', tf('doctor.remote_ok', { remote }))]
  } catch (e) {
    return [say('git.fetch', 'fail', tf('doctor.remote_failed', { remote }), reason(e))]
  }
}

function setupScript(root: string): Check {
  const say = check('setup')
  const { setup } = worktreeConfigAsWritten(new Store(root))
  if (setup.length) return say('setup.script', 'pass', tf('doctor.setup_ok', { n: setup.length }))
  if (projectEnv.conductorScripts(root)?.setup) return say('setup.script', 'warn', t('doctor.setup_conductor'), t('doctor.setup_conductor_fix'))
  return say('setup.script', 'pass', t('doctor.setup_none'))
}

/** The secrets the project declares. */
const secrets = async (root: string): Promise<Check[]> =>
  (await projectEnv.check(root)).map(({ name, error }) =>
    error === null
      ? check('setup')(`secret.${name}`, 'pass', tf('doctor.secret_ok', { name }))
      : check('setup')(`secret.${name}`, 'fail', tf('doctor.secret_failed', { name }), error)
  )

/** The command agents call. */
function cosmo(): Check {
  const cli = cosmoCli()
  return cli
    ? check('cosmo')('cosmo.cli', 'pass', tf('doctor.cli_ok', { path: cli }))
    : check('cosmo')('cosmo.cli', 'fail', t('doctor.cli_missing'), t('doctor.cli_fix'))
}
