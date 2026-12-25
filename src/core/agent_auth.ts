import fs from 'node:fs'
import { launchEnv } from './accounts'
import { type ProviderSettings, secrets } from './config'
import { answerKey, AuthStatus, keep } from './agent_auth/answers'
import { authSpec } from './agent_auth/specs'
import { parseStatus } from './agent_auth/status_text'
import * as home from './home'
import { capture } from './process'
import { resolveCommand } from './providers'
import { specOf } from './providers/specs'
import { ownEnv } from './providers/command'
import type { AgentKind, Env } from './providers/types'
import { TrustEnv } from './trust'
import { limiter, SharedCalls } from './util/async'

export { type AuthState, AuthStatus, cached, checking } from './agent_auth/answers'
export { asksToSignIn, type Prompted, scan } from './agent_auth/screen'

/**
 * Signing agents in and out from inside Cosmo, and reading whether they are, without starting a session. The agents do the signing
 * in themselves (`agent_auth/specs.ts` has their commands); Cosmo never reads a credential. An `account` is a saved one of `accounts`,
 * or null for the System default.
 */

/**
 * What a sign-in, sign-out or status command runs with: the user's variables for the agent and the account's folder. Never the API
 * key from Cosmo's settings.
 */
const commandEnv = (settings: ProviderSettings, account: string | null): Env => [...ownEnv(settings), ...launchEnv(settings.kind, account)]

// ---- status ----

const LIMIT_MS = 20_000

/** Grok does not delete its file when it signs out, it leaves `{}` in it. */
const isFilled = (file: string): boolean => (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 4

/** Whether the agent is signed in, by the best answer there is: its status command, its login file, a variable with a key. */
export async function check(settings: ProviderSettings, account: string | null): Promise<AuthStatus> {
  const { kind } = settings
  const { key_env } = specOf(kind)
  if (settings.auth === 'api_key' && key_env && (await secrets.get(kind))) return AuthStatus.of('signed_in', { api_key: true, via_env: key_env })

  const spec = authSpec(kind)
  const env = commandEnv(settings, account)
  if (spec.status) {
    const { args, format } = spec.status
    // Outside any project, and not in the temporary folder, where other users of the computer can put settings for the agent.
    const reply = await capture(resolveCommand(settings), args, { cwd: home.dir(), env, limit: LIMIT_MS }).catch(() => null)
    const status = reply && parseStatus(format, reply.code, reply.stdout, reply.stderr)
    if (status && status.state !== 'unknown') return status
  }

  const seen = TrustEnv.forLaunch(env)
  const who = spec.who?.(seen) ?? null
  if (who || (spec.login_file && isFilled(spec.login_file(seen)))) return AuthStatus.of('signed_in', { who })
  const variable = spec.variables?.find((name) => seen.get(name))
  if (variable) return AuthStatus.of('signed_in', { via_env: variable })
  return AuthStatus.of(spec.only_file ? 'signed_out' : 'unknown')
}

const calls = new SharedCalls()
/** The settings ask about every installed agent at once. */
const fewAtATime = limiter(4)

/** Reads the sign-in again and keeps the answer (`cached`, `checking`); `detect.onChange` tells when it is there. */
export function refresh(settings: ProviderSettings, account: string | null): Promise<void> {
  const key = answerKey(settings.kind, account)
  return keep(key, calls.run(key, () => check(settings, account), fewAtATime))
}

// ---- signing in and out ----

export type Action = 'login' | 'device_login' | 'logout'

/** What the sign-in panel runs in its terminal. */
export interface AuthLaunch {
  program: string
  args: string[]
  env: Env
  /** The agent itself runs, and the user signs in with this slash command there; empty: the agent asks by itself. */
  in_agent: string | null
}

/** A command after the agent's executable, or the slash command to use inside the agent. */
function wayTo(action: Action, kind: AgentKind): string[] | string | null {
  const { login, in_agent_login, device_login, logout, in_agent_logout } = authSpec(kind)
  const ways = { login: login ?? in_agent_login, device_login, logout: logout ?? in_agent_logout }
  return ways[action] ?? null
}

export const supports = (kind: AgentKind, action: Action): boolean => wayTo(action, kind) !== null

/** null: the agent has no way to do that. */
export function launch(settings: ProviderSettings, action: Action, account: string | null): AuthLaunch | null {
  const way = wayTo(action, settings.kind)
  if (way === null) return null
  const start = { program: resolveCommand(settings), env: commandEnv(settings, account) }
  return typeof way === 'string' ? { ...start, args: specOf(settings.kind).launch_args, in_agent: way } : { ...start, args: way, in_agent: null }
}
