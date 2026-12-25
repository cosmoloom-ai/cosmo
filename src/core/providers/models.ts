import { isDeepStrictEqual } from 'node:util'
import type { ProviderSettings } from '../config'
import { now } from '../model'
import { logWarn } from '../store/log'
import { reason } from '../util/paths'
import { familyRows } from './antigravity_models'
import { availableHere, takesModel } from './catalog'
import { specOf } from './specs'
import { Effort } from './choices'
import { type ListedModels, ModelEntry } from './model_entry'
import { listModels } from './model_listing'
import type { AgentKind } from './types'

export { ListedModels, ModelEntry } from './model_entry'

/**
 * Which models an agent offers. Agents whose CLI can print its models are asked, and the answer is kept in the agent's settings
 * (`ProviderSettings.listed`); there is no built-in list to fall back on. The others offer only the ids the user added.
 */

const HOUR = 3600
const DAY = 24 * HOUR
/** A listing waits this long before Cosmo asks again by itself. */
const RETRY_PAUSE = HOUR
/** The same while it listed none yet: it may have waited for a sign-in in a terminal, of which Cosmo hears nothing. */
const FIRST_PAUSE = 60

/** Agents whose listing names each model's reasoning levels. */
const LEVELS_PER_MODEL = new Set<AgentKind>(['opencode', 'opencode2', 'codex', 'claude_code', 'claude_agent_teams', 'kimi', 'auggie', 'omp', 'ante'])

// ---- what pickers offer ----

/** The models to pick from ("default" not included): the last listing, local Ollama models, then the user's own ids. */
export function modelChoices(settings: ProviderSettings): ModelEntry[] {
  const listed = settings.listed?.models ?? []
  const choices = settings.kind === 'antigravity' ? familyRows(listed) : [...listed]
  choices.push(...settings.local_tags.map((tag) => ModelEntry.new_(`ollama:${tag}`, `Ollama · ${tag}`)))
  const ids = new Set(['default', ...choices.map((model) => model.id)])
  for (const extra of settings.extra_models) {
    if (!ids.has(extra)) choices.push(ModelEntry.new_(extra))
    ids.add(extra)
  }
  return choices
}

export const listedModel = (settings: ProviderSettings, model: string): ModelEntry | null =>
  settings.listed?.models.find((entry) => entry.id === model) ?? null

/** The model a session runs on when none is chosen, if the agent says so. */
export const defaultModel = ({ listed }: ProviderSettings): ModelEntry | null => listed?.models.find((entry) => entry.is_default) ?? null

/** What `model` was listed as; for `default` the model that is. */
const entryOf = (settings: ProviderSettings, model: string): ModelEntry | null =>
  !model || model === 'default' ? defaultModel(settings) : listedModel(settings, model)

/** The reasoning levels `model` was listed with, by its CLI's names. */
export const modelEfforts = (settings: ProviderSettings, model: string): string[] => entryOf(settings, model)?.efforts ?? []

/**
 * The CLI's names for the levels a session on `model` takes: the ones the model was listed with, else the ones the agent's
 * effort flag takes.
 */
export function levelNames(settings: ProviderSettings, model: string): string[] {
  if (entryOf(settings, model)?.no_effort) return []
  const own = settings.kind === 'antigravity' ? modelChoices(settings).find((entry) => entry.id === model)?.efforts : modelEfforts(settings, model)
  return own?.length ? own : (specOf(settings.kind).effort?.levels ?? [])
}

/** The efforts a session on `model` can pick, Default first, then as its CLI lists them; none when it takes no level. */
export function effortChoices(settings: ProviderSettings, model: string): Effort[] {
  const levels = new Set(levelNames(settings, model).map(Effort.fromLevel).filter((level) => level !== null))
  return levels.size ? ['default', ...levels] : []
}

/** The level a session on `model` runs at when none is chosen; null: its agent does not say. */
export function defaultEffort(settings: ProviderSettings, model: string): Effort | null {
  const level = entryOf(settings, model)?.default_effort
  return level ? Effort.fromLevel(level) : null
}

/**
 * The level a session on `model` runs at when `effort` was picked, maybe for another model: its neighbour where the model lacks
 * it, the highest for one above an agent's own levels, else Default.
 */
export function effortOn(settings: ProviderSettings, model: string, effort: Effort): Effort {
  const choices = effortChoices(settings, model)
  if (choices.includes(effort)) return effort
  if (effort === 'low' && choices.includes('minimal')) return 'minimal'
  if (effort === 'max' && choices.includes('xhigh')) return 'xhigh'
  // A model that names its levels is left at its own default instead.
  const capped = Effort.isAboveHigh(effort) && modelEfforts(settings, model).length === 0
  return (capped && choices.toSorted((a, b) => Effort.rank(a) - Effort.rank(b)).at(-1)) || 'default'
}

/** The CLI's name for `effort` among `levels`: Low is `minimal` and Max is `xhigh` where there is no such level. */
export function variantFor(levels: string[], effort: Effort): string | null {
  const named = (wanted: Effort): string | null => levels.find((level) => Effort.fromLevel(level) === wanted) ?? null
  return named(effort) ?? (effort === 'low' ? named('minimal') : effort === 'max' ? named('xhigh') : null)
}

/** A model's levels in the order Codex's effort keys (Alt+, and Alt+.) walk them: the plain ones as listed, `max`, `ultra`. */
export function effortKeyOrder(levels: string[]): string[] {
  const place = (level: string): number => ['max', 'ultra'].indexOf(level.toLowerCase())
  return levels.toSorted((a, b) => place(a) - place(b))
}

// ---- asking the CLIs ----

/** Cosmo lists models only for agents with a listing command and a model flag that run on this system. */
export function canList(kind: AgentKind): boolean {
  const spec = specOf(kind)
  return (kind === 'ollama' || spec.list_models !== null) && takesModel(spec) && availableHere(spec)
}

/** OpenCode's listing leaves its background server running, and an Agent Client Protocol one opens a session. */
const isCostly = (kind: AgentKind): boolean => kind === 'opencode' || kind === 'opencode2' || specOf(kind).list_models?.reply === 'acp'

/** No listing yet, an empty one, an old one (a CLI that was updated has other models), or one from before levels were kept. */
export function listingStale(settings: ProviderSettings, at: number): boolean {
  const { listed, kind } = settings
  return !listed?.models.length || at - listed.at > (isCostly(kind) ? DAY : HOUR) || (LEVELS_PER_MODEL.has(kind) && !listed.with_levels)
}

const asking = new Map<AgentKind, Promise<ListedModels>>()
const lastAsked = new Map<AgentKind, number>()

/** Is this agent being asked for its models right now? */
export const running = (kind: AgentKind): boolean => asking.has(kind)

/** Resolves once no question to this agent is under way, whatever came of it. */
export const settled = async (kind: AgentKind): Promise<void> => void (await asking.get(kind)?.catch(() => {}))

/**
 * Whether to ask an agent for its models now. `picker`: a model picker opened, and the last answer is old. `launch`: Cosmo
 * started, which asks however fresh the last answer is. `forced`: the user pressed Refresh. The first two leave an hour between tries, or a minute
 * while it listed none.
 */
export function due(settings: ProviderSettings, why: 'picker' | 'launch' | 'forced'): boolean {
  const { kind } = settings
  if (process.env.COSMO_NO_MODEL_LISTING !== undefined || !canList(kind) || running(kind)) return false
  if (why === 'forced') return true
  if (now() - (lastAsked.get(kind) ?? 0) < (settings.listed?.models.length ? RETRY_PAUSE : FIRST_PAUSE)) return false
  return why === 'picker' ? listingStale(settings, now()) : askAtLaunch(settings)
}

/** At launch a costly listing is asked for only while there is none at all. */
const askAtLaunch = ({ kind, disabled, listed }: ProviderSettings): boolean => !disabled && !(isCostly(kind) && listed?.models.length)

/** Asks the agent for its models (up to 30 s), to be kept as `ProviderSettings.listed`. Callers at the same moment share one run. */
export function list(settings: ProviderSettings): Promise<ListedModels> {
  const { kind } = settings
  const current = asking.get(kind)
  if (current) return current
  lastAsked.set(kind, now())
  const asked = listModels(settings)
    .then((models) => ({ at: now(), models, with_levels: true }))
    .finally(() => asking.delete(kind))
  asking.set(kind, asked)
  return asked
}

/** Whether a listing says something the last one did not: only then are the settings saved for it. */
export const isNews = (last: ListedModels | null, listed: ListedModels): boolean => !last?.with_levels || !isDeepStrictEqual(last.models, listed.models)

/**
 * Asks agents after a start, one CLI at a time so that the window and restored sessions are not slowed down. `onListed` gets each
 * answer as it comes, and whether it is news; a failure is only logged.
 */
export async function listAll(all: ProviderSettings[], onListed: (kind: AgentKind, listed: ListedModels, news: boolean) => void): Promise<void> {
  for (const settings of all) {
    try {
      const listed = await list(settings)
      onListed(settings.kind, listed, isNews(settings.listed, listed))
    } catch (error) {
      logWarn(`${specOf(settings.kind).name}: listing its models failed: ${reason(error)}`)
    }
  }
}

/** The model of a run on local models: Codex and Ollama would otherwise try to download one of their own choice. */
export async function localDefault(settings: ProviderSettings, model: string): Promise<string> {
  if (settings.kind !== 'ollama' || (model && model !== 'default')) return model
  return (await list(settings)).models[0]!.id
}
