import { createInterface } from 'node:readline'
import { childEnded, ProcessTree, spawn } from '../process'
import { reason } from '../util/paths'
import { VERSION } from '../version'
import { Effort } from './choices'
import { distinct, ModelEntry, withDefault } from './model_entry'
import { labelFromId } from './model_names'
import { type Json, rows, text } from './model_replies'
import type { Env } from './types'

// Agents that list their models in a conversation: Codex's app server, and the Agent Client Protocol (ACP).

const CLIENT = { name: 'cosmo', title: 'Cosmo', version: VERSION }
/** What a server gets to end by itself once its input closes: it saves its model cache on the way. */
const GRACE_MS = 1500
const MAX_PAGES = 20
/** Far more than any listing; a server that prints without end is stopped here. */
const MAX_OUTPUT = 16 << 20

type Call = (method: string, params: unknown) => Promise<Json>

/** A JSON-RPC conversation over a program's stdin and stdout, a message a line; everything ends after `limit`. */
async function converse<T>(
  program: string,
  args: string[],
  cwd: string,
  env: Env,
  limit: number,
  ask: (call: Call, notify: (method: string) => void) => Promise<T>
): Promise<T> {
  const child = spawn(program, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
  const tree = child.pid === undefined ? null : ProcessTree.contain(child.pid, childEnded(child))
  const waiting = new Map<number, { method: string; resolve: (result: Json) => void; reject: (error: Error) => void }>()
  let over: ((method: string) => Error) | null = null
  let calls = 0

  const end = (why: (method: string) => Error): void => {
    over ??= why
    for (const { method, reject } of waiting.values()) reject(over(method))
    waiting.clear()
  }
  child.on('error', (error) => end(() => new Error(`could not start ${program}: ${reason(error)}`)))
  child.stdin!.on('error', () => {})
  let printed = 0
  child.stdout!.on('data', (chunk: Buffer) => {
    printed += chunk.length
    if (printed <= MAX_OUTPUT) return
    end(() => new Error('its answer is too long'))
    tree?.kill()
  })
  const lines = createInterface({ input: child.stdout! })
  lines.on('close', () => end((method) => new Error(`no answer to ${method}`)))
  lines.on('line', (line) => {
    let message: Json
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    // Notices and the server's own requests are not answers.
    const call = message?.method === undefined ? waiting.get(message?.id) : undefined
    if (!call) return
    waiting.delete(message.id)
    if (message.error) call.reject(new Error(`${call.method}: ${text(message.error.message) ?? JSON.stringify(message.error)}`))
    else call.resolve(message.result ?? {})
  })
  const timer = setTimeout(() => end(() => new Error('timed out')), limit)

  const send = (message: object): void => void child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const call: Call = (method, params) =>
    new Promise((resolve, reject) => {
      if (over) return reject(over(method))
      const id = ++calls
      waiting.set(id, { method, resolve, reject })
      send({ id, method, params })
    })
  try {
    return await ask(call, (method) => send({ method }))
  } finally {
    clearTimeout(timer)
    child.stdin!.end()
    const stop = setTimeout(() => tree?.kill(), GRACE_MS)
    child.on('exit', () => {
      clearTimeout(stop)
      tree?.kill()
    })
  }
}

// ---- Codex ----

/** One `model/list` result: its visible models and where the next page starts. */
export function codexPage(result: Json): { models: ModelEntry[]; next: string | null } {
  const models = rows(result.data).filter((row) => row.hidden !== true).flatMap((row) => {
    const id = text(row.model) ?? text(row.id)
    if (!id) return []
    const efforts = rows(row.supportedReasoningEfforts).map((level) => text(level.reasoningEffort) ?? text(level.effort) ?? text(level))
      .filter((level) => level !== null && !/\s/.test(level)) as string[]
    const preset = text(row.defaultReasoningEffort)
    return [{ ...ModelEntry.new_(id, text(row.displayName) ?? id), efforts, default_effort: preset && efforts.includes(preset) ? preset : null, is_default: row.isDefault === true }]
  })
  return { models, next: text(result.nextCursor) }
}

/** What the user's own config says about new sessions; a Codex that cannot tell has none. */
const codexConfig = (call: Call): Promise<Json> => call('config/read', { includeLayers: false }).then((result) => result.config ?? {}, () => ({}))

/** The model and the level the user set in Codex's config come before the ones it was made with. */
export function asConfigured(models: ModelEntry[], config: Json): ModelEntry[] {
  const level = text(config.model_reasoning_effort)
  return withDefault(models, text(config.model)).map((model) => (level && model.efforts.includes(level) ? { ...model, default_effort: level } : model))
}

export const codexModels = (program: string, args: string[], cwd: string, env: Env, limit: number): Promise<ModelEntry[]> =>
  converse(program, args, cwd, env, limit, async (call, notify) => {
    await call('initialize', { clientInfo: CLIENT })
    notify('initialized')
    const found: ModelEntry[] = []
    let cursor: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const { models, next } = codexPage(await call('model/list', { limit: 100, includeHidden: false, ...(cursor && { cursor }) }))
      found.push(...models)
      if (!next) break
      cursor = next
    }
    return asConfigured(distinct(found), await codexConfig(call))
  })

// ---- Agent Client Protocol ----

/** An option's values, which may come in groups. */
const optionValues = (option: Json): Json[] => rows(option.options).flatMap((value) => (Array.isArray(value.options) ? optionValues(value) : [value]))

/** Qwen Code ends an id with how it signs in: `qwen3-coder(openai)`. */
const plainId = (id: string): string => /^(.+)\([^(]*\)$/.exec(id)?.[1] ?? id

function acpEntry(rawId: unknown, rawName: unknown): ModelEntry[] {
  const given = text(rawId)
  if (!given) return []
  const id = plainId(given)
  const name = text(rawName)
  return [ModelEntry.new_(id, name && name !== id ? name : labelFromId(id))]
}

/** The models a new session offers. The reasoning levels it names are those of the model it starts on. */
export function acpSession(session: Json): ModelEntry[] {
  const option = (category: string): Json | undefined => rows(session.configOptions).find((o) => o.category === category)
  let found = rows(session.models?.availableModels).flatMap((model) => acpEntry(model.modelId, model.name))
  let current = text(session.models?.currentModelId)
  const models = option('model')
  if (!found.length && models) {
    found = optionValues(models).flatMap((model) => acpEntry(model.value, model.name))
    current = text(models.currentValue)
  }
  const levels = option('thought_level')
  const starts = current && found.find((model) => model.id === plainId(current))
  if (starts) starts.is_default = true
  if (levels && starts) starts.efforts = optionValues(levels).flatMap((level) => text(level.value) ?? []).filter((level) => Effort.fromLevel(level) !== null)
  return distinct(found)
}

/** Opens a session in `cwd`, an empty folder, and removes it again. */
export const acpModels = (program: string, args: string[], cwd: string, env: Env, limit: number): Promise<ModelEntry[]> =>
  converse(program, args, cwd, env, limit, async (call) => {
    const hello = await call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: CLIENT })
    const session = await call('session/new', { cwd, mcpServers: [] })
    const can = hello.agentCapabilities?.sessionCapabilities
    for (const what of ['close', 'delete']) {
      if (can?.[what]) await call(`session/${what}`, { sessionId: session.sessionId }).catch(() => {})
    }
    return acpSession(session)
  })
