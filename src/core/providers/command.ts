import { type ProviderSettings, secrets } from '../config'
import { cosmoCli } from '../doctor'
import { which } from '../process'
import { specOf } from './catalog'
import type { Env } from './types'

/** The executable to start: the configured command, or an installed alias of the agent when its usual command is not there. */
export function resolveCommand({ kind, command }: ProviderSettings): string {
  if (kind === 'ollama') return cosmoCli() ?? 'cosmo'
  const spec = specOf(kind)
  if (command !== spec.command || which(command)) return command
  return spec.aliases.find((alias) => which(alias)) ?? command
}

/** The API key's variable, when the agent runs on a key. */
export async function apiKeyEnv({ kind, auth }: ProviderSettings): Promise<Env> {
  const { key_env } = specOf(kind)
  const key = auth === 'api_key' && key_env ? await secrets.get(kind) : null
  return key_env && key ? [[key_env, key]] : []
}

/** The user's own variables for every run of the agent. */
export const ownEnv = ({ env }: ProviderSettings): Env => [...env].map(([name, value]): [string, string] => [name.trim(), value]).filter(([name]) => name)

/** The environment of a run that only asks the CLI something (its models, a one-shot answer). */
export const askEnv = async (settings: ProviderSettings): Promise<Env> => [...ownEnv(settings), ...(await apiKeyEnv(settings))]
