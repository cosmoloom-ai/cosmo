import fs from 'node:fs'
import path from 'node:path'
import { claudeEmail } from '../accounts'
import type { AgentKind } from '../providers/types'
import type { TrustEnv } from '../trust'
import { claudeConfigFile } from '../trust/claude'

/** What a status command prints: Claude's JSON, a sentence with an exit code, or a list of saved credentials. */
export type StatusFormat = 'claude_json' | 'text' | 'credential_list'

/**
 * How one agent signs in and out and how that can be read without starting a session: only what its own documentation names. Commands
 * are arguments after the agent's executable.
 */
export interface AuthSpec {
  login?: string[]
  /** The same with a code to enter, for when the browser's answer cannot reach this computer. */
  device_login?: string[]
  /** The slash command inside the agent, when there is no command to sign in; empty: the agent asks by itself. */
  in_agent_login?: string
  logout?: string[]
  in_agent_logout?: string
  status?: { args: string[]; format: StatusFormat }
  /** The file the sign-in writes. It is there with something in it or not; it is never read. */
  login_file?: (env: TrustEnv) => string
  /** Without the file the agent is signed out: it keeps its sign-in nowhere else. */
  only_file?: boolean
  /** The account in a record of the agent that holds no secret. */
  who?: (env: TrustEnv) => string | null
  /** Variables that sign the CLI in by themselves. */
  variables?: string[]
}

const inHome = (env: TrustEnv, variable: string, usual: string): string => env.get(variable) ?? path.join(env.home(), usual)

const CLAUDE: AuthSpec = {
  login: ['auth', 'login'],
  logout: ['auth', 'logout'],
  status: { args: ['auth', 'status'], format: 'claude_json' },
  login_file: (env) => path.join(inHome(env, 'CLAUDE_CONFIG_DIR', '.claude'), '.credentials.json'),
  who: (env) => claudeEmail(claudeConfigFile(env)),
  variables: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']
}

const OPENCODE: AuthSpec = { login: ['auth', 'login'], logout: ['auth', 'logout'], status: { args: ['auth', 'list'], format: 'credential_list' } }

const QODER: AuthSpec = { in_agent_login: '/login', in_agent_logout: '/logout', variables: ['QODER_PERSONAL_ACCESS_TOKEN'] }

const SPECS: Partial<Record<AgentKind, AuthSpec>> = {
  claude_code: CLAUDE,
  claude_agent_teams: CLAUDE,
  // Runs on this computer, without an account.
  ollama: {},
  codex: {
    login: ['login'],
    device_login: ['login', '--device-auth'],
    logout: ['logout'],
    status: { args: ['login', 'status'], format: 'text' },
    login_file: (env) => path.join(inHome(env, 'CODEX_HOME', '.codex'), 'auth.json'),
    only_file: true,
    variables: ['CODEX_API_KEY']
  },
  antigravity: {
    login: ['login'],
    device_login: ['login', '--no-browser'],
    logout: ['logout'],
    status: { args: ['login', '--status'], format: 'text' }
  },
  copilot: {
    login: ['login'],
    device_login: ['login', '--device-code'],
    in_agent_logout: '/logout',
    who: copilotUser,
    variables: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']
  },
  cursor: { login: ['login'], logout: ['logout'], status: { args: ['status'], format: 'text' }, variables: ['CURSOR_API_KEY'] },
  opencode: OPENCODE,
  opencode2: OPENCODE,
  kilocode: OPENCODE,
  grok: {
    login: ['login'],
    device_login: ['login', '--device-auth'],
    logout: ['logout'],
    login_file: (env) => path.join(env.home(), '.grok', 'auth.json'),
    only_file: true,
    variables: ['XAI_API_KEY']
  },
  kimi: { login: ['login'], in_agent_logout: '/logout' },
  qwen_code: { in_agent_login: '/auth', in_agent_logout: '/logout' },
  kiro: {
    login: ['login'],
    device_login: ['login', '--use-device-flow'],
    logout: ['logout'],
    status: { args: ['whoami'], format: 'text' },
    variables: ['KIRO_API_KEY']
  },
  goose: { login: ['configure'] },
  amp: { login: ['login'], logout: ['logout'], variables: ['AMP_API_KEY'] },
  cline: { login: ['auth'] },
  continue: { login: ['login'], variables: ['CONTINUE_API_KEY'] },
  droid: { in_agent_login: '/login', in_agent_logout: '/logout', variables: ['FACTORY_API_KEY'] },
  crush: { login: ['login'], variables: ['HYPER_API_KEY'] },
  auggie: { login: ['login'], logout: ['logout'], variables: ['AUGMENT_SESSION_AUTH'] },
  devin: { login: ['auth', 'login'], logout: ['auth', 'logout'], status: { args: ['auth', 'status'], format: 'text' } },
  mistral_vibe: { login: ['--setup'], variables: ['MISTRAL_API_KEY'] },
  deepseek_harness: { variables: ['DEEPSEEK_API_KEY'] },
  qoder: QODER,
  qoder_cn: QODER,
  codebuddy: { in_agent_login: '/login', in_agent_logout: '/logout', variables: ['CODEBUDDY_AUTH_TOKEN', 'CODEBUDDY_API_KEY'] },
  rovo_dev: {
    login: ['rovodev', 'auth', 'login'],
    logout: ['rovodev', 'auth', 'logout'],
    status: { args: ['rovodev', 'auth', 'status'], format: 'text' }
  },
  hermes: { login: ['auth'] },
  openclaw: { login: ['onboard'], status: { args: ['models', 'status', '--check'], format: 'text' } },
  pi: { in_agent_login: '/login', in_agent_logout: '/logout', login_file: (env) => path.join(env.home(), '.pi', 'agent', 'auth.json') }
}

/** An agent that documents nothing asks on its first start. */
export const authSpec = (kind: AgentKind): AuthSpec => SPECS[kind] ?? { in_agent_login: '' }

function copilotUser(env: TrustEnv): string | null {
  try {
    const user = JSON.parse(fs.readFileSync(path.join(inHome(env, 'COPILOT_HOME', '.copilot'), 'config.json'), 'utf8')).last_logged_in_user
    return (typeof user === 'string' ? user : user?.login) || null
  } catch {
    return null
  }
}
