import type { ProviderSettings } from '../config'
import { antigravityLaunch } from './antigravity_models'
import { specOf } from './catalog'
import type { Effort, Permission } from './choices'
import { apiKeyEnv, ownEnv, resolveCommand } from './command'
import { effortOn, levelNames, modelEfforts, variantFor } from './models'
import { modelConfig, opencodeV2, ownServer } from './opencode'
import type { AgentKind, AgentSpec, Env } from './types'

/** A ready-to-start interactive run. */
export interface Launch {
  program: string
  args: string[]
  env: Env
  /** Text to type once the agent's UI is ready, then Enter. */
  typed: string | null
}

/** Arguments and environment one choice adds to a run. */
interface Part {
  args: string[]
  env: Env
}

/** Arguments to resume a session; none when the CLI documents no way. */
const resumeArgs = ({ resume }: AgentSpec, session: string): string[] => resume?.split(' ').map((word) => word.replace('{id}', session)) ?? []

/** The interactive run: the agent's plain command and only the flags the user picked. `promptLine` is one line, or empty. */
export function launch(
  kind: AgentKind,
  settings: ProviderSettings,
  model: string,
  effort: Effort,
  permission: Permission,
  promptLine: string
): Promise<Launch> {
  return launchWith(kind, settings, model, effort, permission, promptLine, [], null)
}

/**
 * `launch` with Cosmo's own arguments for this agent (`extra`, before the prompt) and the session to go on with; an agent that
 * cannot resume starts fresh.
 */
export async function launchWith(
  kind: AgentKind,
  settings: ProviderSettings,
  model: string,
  effort: Effort,
  permission: Permission,
  promptLine: string,
  extra: string[],
  resume: string | null
): Promise<Launch> {
  const spec = specOf(kind)
  const resumed = resume === null ? [] : resumeArgs(spec, resume)
  // A resume written as a subcommand (`codex resume <id>`) comes before everything else.
  const start = resumed[0]?.startsWith('-') ? [...spec.launch_args, ...resumed] : [...resumed, ...spec.launch_args]
  const allowed = permissionPart(spec, permission)
  const prompt = promptPart(spec, promptLine)

  const tag = localTag(kind, model)
  const v2 = await opencodeV2(kind, settings)
  const picked = tag ? localPart(kind, settings, tag) : modelPart(kind, settings, model, effort, v2)
  const env: Env = [...allowed.env, ...picked.env]
  // What points an agent at the local model stays, whatever the user set for its own service.
  const fixed = new Set(tag ? env.map(([name]) => name.toUpperCase()) : [])
  env.push(...ownEnv(settings).filter(([name]) => !fixed.has(name.toUpperCase())))
  if (v2) env.push(...configFor(kind, settings, model, effort, env))
  if (!tag) env.push(...(await apiKeyEnv(settings)))

  const program = resolveCommand(settings)
  return {
    program,
    args: [...(v2 ? await ownServer(program) : []), ...start, ...allowed.args, ...picked.args, ...leftOut(spec, settings), ...settings.extra_args, ...extra, ...prompt],
    env,
    typed: spec.prompt.kind === 'type' && promptLine ? promptLine : null
  }
}

/** What the user gave the agent itself and does not want in Cosmo's sessions: all of it is read, and paid for, in each of them. */
const leftOut = ({ without }: AgentSpec, { own_skills, own_servers }: ProviderSettings): string[] => [...((!own_skills && without.skills) || []), ...((!own_servers && without.servers) || [])]

/** The flags of a permission choice; one the CLI has no flag for adds nothing. */
function permissionPart({ permissions: flags }: AgentSpec, permission: Permission): Part {
  switch (permission) {
    case 'plan':
      return { args: flags.plan ?? flags.ask ?? [], env: [] }
    case 'auto':
      return { args: flags.accept_edits ?? flags.auto ?? [], env: [] }
    case 'full':
      return { args: flags.full ?? [], env: flags.full_env ? [flags.full_env] : [] }
    case 'cli':
    case 'inherit':
      return { args: [], env: [] }
  }
}

function promptPart({ prompt }: AgentSpec, line: string): string[] {
  if (!line) return []
  switch (prompt.kind) {
    case 'arg':
      return prompt.separator ? ['--', line] : [line]
    case 'flag':
      return [prompt.value, line]
    case 'joined':
      return [prompt.value + line]
    case 'type':
      return []
  }
}

/** The tag of `ollama:<tag>`: a local model in an agent that can run one. */
export const localTag = (kind: AgentKind, model: string): string | null =>
  (kind === 'codex' || kind === 'aider') && model.startsWith('ollama:') ? model.slice('ollama:'.length) : null

export const localPort = ({ ollama_port }: ProviderSettings): number => ollama_port ?? 11434

function localPart(kind: AgentKind, settings: ProviderSettings, tag: string): Part {
  const host = `http://127.0.0.1:${localPort(settings)}`
  if (kind === 'aider') return { args: ['--model', `ollama_chat/${tag}`], env: [['OLLAMA_API_BASE', host]] }
  const env: Env = [['CODEX_OSS_BASE_URL', `${host}/v1`], ['OLLAMA_HOST', host]]
  return { args: ['--oss', '--local-provider', 'ollama', '--model', tag], env }
}

function modelPart(kind: AgentKind, settings: ProviderSettings, wanted: string, effort: Effort, v2: boolean): Part {
  const spec = specOf(kind)
  const { model, level } = choice(kind, settings, wanted, effort)
  const args = kind === 'ollama' ? ['--port', String(localPort(settings))] : []
  if (model && spec.model_flag && !v2) args.push(...modelArgs(spec, spec.model_flag, model))
  if (!level || !spec.effort) return { args, env: [] }
  switch (spec.effort.kind) {
    case 'value':
      return { args: [...args, spec.effort.flag, level], env: [] }
    case 'codex_config':
      return { args: [...args, '-c', `model_reasoning_effort=${level}`], env: [] }
    case 'env':
      return { args, env: [[spec.effort.name, level]] }
  }
}

function modelArgs({ provider_flag }: AgentSpec, flag: string, model: string): string[] {
  const slash = model.indexOf('/')
  return provider_flag && slash >= 0 ? [provider_flag, model.slice(0, slash), flag, model.slice(slash + 1)] : [flag, model]
}

/** The model and the CLI's name of the level a run passes; null: the agent's own. */
export function choice(kind: AgentKind, settings: ProviderSettings, wanted: string, effort: Effort): { model: string | null; level: string | null } {
  const model = wanted === 'default' ? null : wanted || null
  if (kind === 'antigravity') return antigravityLaunch(settings.listed?.models ?? [], model, effort)
  return { model, level: variantFor(levelNames(settings, wanted), effortOn(settings, wanted, effort)) }
}

/** OpenCode 2's config for the model; its reasoning level is a variant of the model (`provider/model#variant`). */
function configFor(kind: AgentKind, settings: ProviderSettings, wanted: string, effort: Effort, env: Env): Env {
  const { model } = choice(kind, settings, wanted, effort)
  if (!model) return []
  const variant = variantFor(modelEfforts(settings, model), effort)
  return modelConfig(env, variant ? `${model}#${variant}` : model)
}

/**
 * What a run needs in its environment for its model on top of its arguments: OpenCode 2's inline config, merged with the one
 * `base` sets. MCP delivery gets it first, because it adds its servers to the same variable.
 */
export async function configEnv(kind: AgentKind, settings: ProviderSettings, model: string, effort: Effort, base: Env): Promise<Env> {
  return (await opencodeV2(kind, settings)) ? configFor(kind, settings, model, effort, base) : []
}
