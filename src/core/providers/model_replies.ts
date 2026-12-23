import { distinct, ModelEntry, withDefault } from './model_entry'
import { claudeName, labelFromId } from './model_names'
import type { Reply } from './types'

// What the agents' listing commands print. A reader takes the rows it knows and passes over everything else (notices, headings).

/** JSON of unknown shape. */
export type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

/** A string with something in it, trimmed. */
export const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)
export const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.filter((row) => row !== null && row !== undefined) : [])
export const texts = (value: unknown): string[] => rows(value).map(text).filter((word) => word !== null)

const lines = (out: string): string[] => out.split(/\r?\n/)
const entries = <T>(items: T[], read: (item: T) => ModelEntry | null): ModelEntry[] => items.map(read).filter((entry) => entry !== null)
const generated = (id: string): ModelEntry => ModelEntry.new_(id)

/** The JSON object in what a CLI printed, notices around it allowed. */
function jsonIn(out: string): Json {
  for (const candidate of [out, out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)]) {
    try {
      const value = JSON.parse(candidate)
      if (value !== null && typeof value === 'object') return value
    } catch {
      // Not only JSON: try what stands between the outermost braces.
    }
  }
  return {}
}

function withLevels(entry: ModelEntry, efforts: string[], preset: unknown): ModelEntry {
  const level = text(preset)
  return { ...entry, efforts, default_effort: level && efforts.includes(level) ? level : null }
}

/** `id<TAB>label`; older builds print display names only (`Gemini 3 Pro (High)`). */
function tabSeparated(raw: string): ModelEntry | null {
  const line = raw.trim()
  const tab = line.indexOf('\t')
  if (tab < 0) return /. \((low|medium|high|thinking)\)$/i.test(line) ? ModelEntry.new_(line, line) : null
  const [id, label] = [line.slice(0, tab).trim(), line.slice(tab + 1).trim()]
  return label && /^\S+$/.test(id) && !/^(id|model)$/i.test(id) ? ModelEntry.new_(id, label) : null
}

/** `id - Name`, maybe marked `(current, default)`, or an id alone. */
function dashLabelled(raw: string): ModelEntry | null {
  const line = raw.trim().replace(/ \(\s*(current|default)\s*(,\s*(current|default)\s*)*\)$/i, '')
  const [, id, label] = /^(\S+)\s+-\s+(\S.*)$/.exec(line) ?? []
  if (id && label) return ModelEntry.new_(id, label)
  return /^[a-z\d]([\w.-]*[a-z\d])?$/i.test(line) ? ModelEntry.new_(line, line) : null
}

/** Provider, model, context, longest answer, thinking, images; the last two are yes or no, which a notice's words are not. */
function tableRow(line: string): ModelEntry | null {
  const [, provider, model, thinking] = /^\s*(\S+)\s+(\S+)\s+\S+\s+\S+\s+(yes|no)\s+(?:yes|no)\s*$/.exec(line) ?? []
  if (!provider || !model) return null
  return { ...ModelEntry.new_(`${provider}/${model}`, `${labelFromId(provider)} ${labelFromId(model)}`), no_effort: thinking === 'no' }
}

/** The first run of `*` / `-` bullets below `Available models:`. */
function bulleted(out: string): ModelEntry[] {
  const all = lines(out)
  const found: ModelEntry[] = []
  const heading = all.findIndex((line) => line.trim() === 'Available models:')
  for (const line of heading < 0 ? [] : all.slice(heading + 1)) {
    const id = /^\s*[*-]\s+([^\s(]+)/.exec(line)?.[1]
    if (id) found.push(generated(id))
    else if (!line.trim() && found.length) break
  }
  return found
}

function ompRow(row: Json): ModelEntry | null {
  const [provider, model] = [text(row.provider), text(row.id)]
  const id = text(row.selector) ?? (provider && model && `${provider}/${model}`)
  if (!id) return null
  const entry = ModelEntry.new_(id, text(row.name) ?? labelFromId(id))
  const levels = 'thinking' in row ? row.thinking : row.selectableEffortLevels
  if (levels === undefined) return entry
  const efforts = texts(levels)
  return { ...entry, efforts, no_effort: efforts.length === 0 }
}

/** `provider/model` lines, each maybe followed by a JSON block that ends at a line of its own. */
function idThenJson(out: string): ModelEntry[] {
  const all = lines(out)
  const found: ModelEntry[] = []
  for (let i = 0; i < all.length; i++) {
    // MiMo adds ` — window 1M, compacts at 900K`.
    const id = all[i]!.split(' — ')[0]!.trim()
    const provider = /^([^\s/{][^\s/]*)\/\S+$/.exec(id)?.[1]
    if (!provider) continue
    let name: string | null = null
    if (all[i + 1]?.startsWith('{')) {
      const start = i + 1
      const close = all.findIndex((line, at) => at >= start && /^(\{\}|\})\s*$/.test(line))
      i = close < 0 ? all.length - 1 : close
      name = text(jsonIn(all.slice(start, i + 1).join('\n')).name)
    }
    found.push(ModelEntry.new_(id, name ? `${provider}/${name}` : id))
  }
  return found
}

/** `Display Name (id)` or an id alone, maybe coloured. */
function nameThenId(raw: string): ModelEntry | null {
  const line = raw.replace(/\u001b(\[[^@-~]*[@-~]|.)/g, '').trim()
  // A trailing `…`: the id is cut.
  if (!line || line === 'MODEL' || line.startsWith('-') || line.endsWith('…')) return null
  const [, name, id] = /^(.*\S)\s+\(([^\s()]+)\)$/.exec(line) ?? []
  if (name && id) return id.startsWith('-') || id.endsWith('…') ? null : ModelEntry.new_(id, name)
  return /\s|[:.,;]$/.test(line) ? null : ModelEntry.new_(line, line)
}

/** `id   description` rows under headings. */
function idAndNote(line: string): ModelEntry | null {
  const id = /^(\S+) {2,}\S/.exec(line)?.[1]
  return id ? ModelEntry.new_(id, labelFromId(id.slice(id.lastIndexOf('/') + 1))) : null
}

/** The values of the `model` setting in `copilot help config`. */
function copilotHelp(out: string): ModelEntry[] {
  const all = lines(out)
  const heading = all.findIndex((line) => line.trimStart().startsWith('`model`:'))
  const found: ModelEntry[] = []
  for (const line of heading < 0 ? [] : all.slice(heading + 1)) {
    const id = /^- "(.*)"$/.exec(line.trim())?.[1]
    if (id === undefined) break
    found.push(generated(id))
  }
  return found
}

/** `--model <model> … supported: (a, b)`, maybe wrapped over lines. */
function supportedInHelp(out: string): ModelEntry[] {
  const list = /--model <model>.*?supported: \(([^)]*)\)/.exec(out.replace(/\s+/g, ' '))?.[1] ?? ''
  return list.split(',').map((id) => id.trim()).filter((id) => /^\S+$/.test(id)).map(generated)
}

/** `{"models":{"<alias>":{display_name, support_efforts, default_effort, overrides:{…}}}}`, in snake or camel case. */
function kimi(out: string): ModelEntry[] {
  return Object.entries<Json>(jsonIn(out).models ?? {}).map(([id, model]) => {
    const field = (snake: string, camel: string): unknown => model.overrides?.[snake] ?? model.overrides?.[camel] ?? model[snake] ?? model[camel]
    const entry = ModelEntry.new_(id, text(field('display_name', 'displayName')) ?? labelFromId(id))
    return withLevels(entry, texts(field('support_efforts', 'supportEfforts')), field('default_effort', 'defaultEffort'))
  })
}

/** `{"providers":[{id, display_name, preferred_models:[{id, effort, supported_efforts}]}]}`. */
function anteProvider(row: Json): ModelEntry[] {
  const provider = text(row.id)
  if (!provider) return []
  const by = text(row.display_name) ?? labelFromId(provider)
  return entries(rows(row.preferred_models), (model) => {
    const id = text(model.id)
    return id ? withLevels(ModelEntry.new_(`${provider}/${id}`, `${labelFromId(id)} (${by})`), texts(model.supported_efforts), model.effort) : null
  })
}

/** OpenCode 2's `api model.list`: `{"data":[{id, providerID, name, variants:[{id}]}]}`; a model's variants are its reasoning levels. */
export function opencodeApi(out: string): ModelEntry[] {
  return entries(rows(jsonIn(out).data), (row) => {
    const [provider, model] = [text(row.providerID), text(row.id)]
    if (!provider || !model || /[/#]/.test(provider) || /[#\s]/.test(model)) return null
    const id = `${provider}/${model}`
    const name = text(row.name)
    const efforts = texts(rows(row.variants).map((variant) => variant.id)).filter((level) => !/[#/\s]/.test(level))
    return { ...ModelEntry.new_(id, name ? `${provider}/${name}` : labelFromId(id)), efforts }
  })
}

/** Claude Code's answer to a `list_models` control request: each row under the model it runs, then the aliases (`opus`). */
function claudeControl(out: string): ModelEntry[] {
  const answer = lines(out).filter((line) => line.includes('control_response')).map(jsonIn)
    .find((message) => message.type === 'control_response' && message.response?.subtype === 'success')
  const models = rows(answer?.response.response?.models).filter((row) => row.disabled !== true && text(row.value))
    .map((row) => {
      const value = text(row.value)!
      return {
        value,
        // `Claude Fable 5.2` → `Fable 5.2`; `Claude 3.5 Sonnet` keeps its vendor.
        label: (text(row.displayName) ?? value).replace(/^Claude (?=[A-Za-z]\S* \d)/, ''),
        runs: text(row.resolvedModel) ?? value,
        efforts: texts(row.supportedEffortLevels),
        takesEffort: row.supportsEffort === true
      }
    })
  // A Claude Code that names no levels at all says nothing about them.
  const namesLevels = models.some((model) => model.efforts.length > 0)
  const found = new Map<string, ModelEntry>()
  const add = (id: string, label: string, model: (typeof models)[number]): void =>
    void found.set(id, { ...ModelEntry.new_(id, label), efforts: model.efforts, no_effort: namesLevels && !model.takesEffort })

  const named = models.filter((model) => model.value !== 'default')
  for (const model of [...named, ...models.filter((m) => m.value === 'default')]) {
    if (model.runs !== 'default' && !found.has(model.runs)) add(model.runs, model.runs === model.value ? model.label : claudeName(model.runs), model)
  }
  for (const model of named) {
    if (found.has(model.value)) continue
    const used = new Set([...found.values()].map((entry) => entry.label))
    const name = claudeName(model.value)
    add(model.value, [model.label, name].find((label) => !used.has(label)) ?? `${name} (${model.value})`, model)
  }
  return withDefault([...found.values()], models.find((model) => model.value === 'default')?.runs ?? null)
}

const READERS: Record<Exclude<Reply, 'codex_rpc' | 'acp'>, (out: string) => ModelEntry[]> = {
  id_per_line: (out) => entries(lines(out), (line) => (/^\s*\S+\s*$/.test(line) ? generated(line.trim()) : null)),
  tab_separated: (out) => entries(lines(out), tabSeparated),
  dash_labelled: (out) => entries(lines(out), dashLabelled),
  table: (out) => entries(lines(out), tableRow),
  bulleted,
  omp_json: (out) => entries(rows(jsonIn(out).models), ompRow),
  id_then_json: idThenJson,
  kiro_json: (out) => texts(rows(jsonIn(out).models).map((row) => row.model_id)).map(generated),
  name_then_id: (out) => entries(lines(out), nameThenId),
  claude_control: claudeControl,
  copilot_help: copilotHelp,
  supported_in_help: supportedInHelp,
  id_and_note: (out) => entries(lines(out), idAndNote),
  kimi_json: kimi,
  reasonix_json: (out) => rows(jsonIn(out).providers).flatMap((provider) => texts(provider.models)).map(generated),
  ante_json: (out) => rows(jsonIn(out).providers).flatMap(anteProvider)
}

/** The models in what a listing command printed. */
export const parseReply = (reply: keyof typeof READERS, out: string): ModelEntry[] => distinct(READERS[reply](out))
