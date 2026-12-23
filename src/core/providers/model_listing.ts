import fs from 'node:fs/promises'
import path from 'node:path'
import type { ProviderSettings } from '../config'
import { configDir } from '../config/dir'
import * as home from '../home'
import { run, which } from '../process'
import * as ollama from '../session/ollama'
import { logWarn } from '../store/log'
import { reason } from '../util/paths'
import { specOf } from './catalog'
import { askEnv, resolveCommand } from './command'
import { localPort } from './launch'
import { distinct, ModelEntry, withDefault } from './model_entry'
import { opencodeApi, parseReply } from './model_replies'
import { acpModels, codexModels } from './model_rpc'
import { opencodeV2 } from './opencode'
import type { ModelListing } from './types'

const LIMIT_MS = 30_000

const CLAUDE_REQUEST = `${JSON.stringify({ type: 'control_request', request_id: 'cosmo-model-discovery', request: { subtype: 'list_models' } })}\n`

/** What Cosmo gives an agent for its listing. In Cosmo's own folder: other users of the computer can put files in the temporary one. */
const own = (name: string): string => path.join(configDir(), 'model-listing', name)

/** Runs the agent's listing with fixed arguments. Throws when there is none, or it lists nothing. */
export async function listModels(settings: ProviderSettings): Promise<ModelEntry[]> {
  const { kind } = settings
  if (kind === 'ollama') {
    const tags = await ollama.tags(localPort(settings))
    if (!tags.length) throw new Error('No local models found. Download one with ollama pull.')
    return tags.map((tag) => ModelEntry.new_(tag, tag))
  }
  const { list_models: listing, name } = specOf(kind)
  if (!listing) throw new Error(`${name} cannot list its models`)
  const program = listing.program ?? resolveCommand(settings)
  if (!which(program)) throw new Error(`${name} is not installed`)
  const found = await ask(settings, listing, program)
  if (!found.length) throw new Error(`${name} listed no models`)
  return found
}

async function ask(settings: ProviderSettings, { args, reply }: ModelListing, program: string): Promise<ModelEntry[]> {
  const env = await askEnv(settings)
  // Outside any project, so no project config changes the answer.
  const cwd = home.dir()
  const output = (words: string[], input?: string): Promise<string> => run(program, words, { cwd, env, input, limit: LIMIT_MS })
  if (reply === 'codex_rpc') return codexModels(program, args, cwd, env, LIMIT_MS)
  if (reply === 'acp') return acpModels(program, args, await emptyFolder(), env, LIMIT_MS)
  if (reply === 'claude_control') {
    const listed = parseReply(reply, await output([...args, '--strict-mcp-config', '--settings', await withoutHooks()], CLAUDE_REQUEST))
    return withDefault(listed, await claudeModel(new Map(env)))
  }
  const ids = async (): Promise<ModelEntry[]> => parseReply(reply, await output(args))
  return (await opencodeV2(settings.kind, settings)) ? opencodeModels(ids, () => output(['api', 'model.list'])) : ids()
}

/** The model the user set in Claude Code for new sessions; its own answer only names the one it recommends. */
async function claudeModel(env: ReadonlyMap<string, string>): Promise<string | null> {
  const set = (name: string): string | undefined => env.get(name) ?? process.env[name]
  const folder = set('CLAUDE_CONFIG_DIR') ?? path.join(home.dir(), '.claude')
  const saved = async (): Promise<unknown> => (JSON.parse(await fs.readFile(path.join(folder, 'settings.json'), 'utf8')) as { model?: unknown } | null)?.model
  const model = set('ANTHROPIC_MODEL') ?? (await saved().catch(() => null))
  // `opus[1m]` is Opus with a longer context.
  return typeof model === 'string' && model && model !== 'default' ? model.replace(/\[\w+\]$/, '') : null
}

/** A settings file that switches the user's hooks off. */
async function withoutHooks(): Promise<string> {
  const file = own('claude.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, '{"disableAllHooks":true}')
  return file
}

/** Where a session reads (and asks to trust) no file of the user's. */
async function emptyFolder(): Promise<string> {
  const folder = own('empty')
  await fs.mkdir(folder, { recursive: true })
  return folder
}

/**
 * OpenCode 2 names each model's reasoning levels only through its server's API. A server that has just started has no catalogue
 * yet: the plain listing waits for it, and the API is asked once more.
 */
async function opencodeModels(ids: () => Promise<ModelEntry[]>, api: () => Promise<string>): Promise<ModelEntry[]> {
  const detailed = async (): Promise<ModelEntry[]> => {
    try {
      return distinct(opencodeApi(await api()))
    } catch (error) {
      logWarn(`OpenCode: listing models through its API failed (${reason(error)}); listing ids only`)
      return []
    }
  }
  const first = await detailed()
  if (first.length) return first
  const plain = await ids()
  const second = await detailed()
  return second.length ? second : plain
}
