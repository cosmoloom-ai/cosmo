import { bump } from '../providers/detect'
import type { AgentKind } from '../providers/types'

export type AuthState = 'signed_in' | 'signed_out' | 'unknown'

/** How an agent is signed in, as far as Cosmo can tell. */
export interface AuthStatus {
  state: AuthState
  /** The account (an email, a user name), when the agent names it. */
  who: string | null
  /** How (`claude.ai`, `ChatGPT`, `API key`, a plan), when the agent says. */
  method: string | null
  /** Signed in through this variable (a key or token), not a login. */
  via_env: string | null
  /** The variable carries the API key from Cosmo's settings. */
  api_key: boolean
}

export const AuthStatus = {
  of: (state: AuthState, known: Partial<AuthStatus> = {}): AuthStatus => ({ state, who: null, method: null, via_env: null, api_key: false, ...known })
}

const answers = new Map<string, AuthStatus>()
const running = new Map<string, Promise<AuthStatus>>()

export const answerKey = (kind: AgentKind, account: string | null): string => (account === null ? kind : `${kind} ${account}`)

/** The last answer for an agent under an account (null: System default); null before the first one. */
export const cached = (kind: AgentKind, account: string | null): AuthStatus | null => answers.get(answerKey(kind, account)) ?? null

/** Is the agent's sign-in being read right now? */
export const checking = (kind: AgentKind, account: string | null): boolean => running.has(answerKey(kind, account))

/** Keeps the answer of `check`; the views hear of its start and its end (`detect.onChange`). */
export async function keep(key: string, check: Promise<AuthStatus>): Promise<void> {
  running.set(key, check)
  bump()
  try {
    answers.set(key, await check)
  } finally {
    // A newer check may have started meanwhile.
    if (running.get(key) === check) running.delete(key)
    bump()
  }
}
