import type { Permission } from '../../providers'
import { filled, items, text, type Json } from '../../session/json'

/** What can be set in an ACP session: its model, how hard it thinks, and the mode it works in. */
export type OptionKind = 'model' | 'effort' | 'mode'

/** One of them, as the agent offers it. */
export interface SessionOption {
  kind: OptionKind
  /** The id of the option; null: an older agent, which has a method of its own for it. */
  id: string | null
  value: string | null
  values: string[]
}

const CATEGORIES: Record<string, OptionKind> = { model: 'model', thought_level: 'effort', mode: 'mode' }

/** The options in an answer or an update; the ones it does not name stay as they were `before`. */
export function optionsFrom(v: Json, before: SessionOption[]): SessionOption[] {
  const found = items(v.configOptions).flatMap((option) => {
    const kind = CATEGORIES[text(option.category)] ?? CATEGORIES[text(option.id)]
    return kind ? [{ kind, id: text(option.id), value: filled(option.currentValue), values: valuesOf(option.options) }] : []
  })
  const older: SessionOption[] = []
  if (v.models) older.push(option('model', v.models.currentModelId, items(v.models.availableModels).map((one) => text(one.modelId))))
  if (v.modes) older.push(option('mode', v.modes.currentModeId, items(v.modes.availableModes).map((one) => text(one.id))))
  const all = new Map(before.map((one) => [one.kind, one]))
  // An answer with the list gives all of it: a level may be gone with the model that had it.
  if (Array.isArray(v.configOptions)) for (const kind of Object.values(CATEGORIES)) if (all.get(kind)?.id) all.delete(kind)
  for (const one of [...older, ...found]) if (one.id !== null || !all.get(one.kind)?.id) all.set(one.kind, one)
  return [...all.values()]
}

const option = (kind: OptionKind, value: Json | undefined, values: string[]): SessionOption => ({ kind, id: null, value: filled(value), values })

/** The values of a list, whose entries may stand in groups. */
const valuesOf = (list: Json | undefined): string[] =>
  items(list).flatMap((one) => (Array.isArray(one.options) ? valuesOf(one.options as unknown as Json) : [text(one.value)]))

/**
 * What agents call their modes, by what the user allows; the first one an agent has is taken. A plain `auto` is not among them: with some
 * agents it asks before anything risky, with others it never asks. The catalogue knows which.
 */
const MODES: Record<Exclude<Permission, 'cli' | 'inherit'>, string[]> = {
  plan: ['plan', 'architect', 'readonly', 'default', 'ask'],
  auto: ['acceptedits', 'autoedit', 'smartapprove'],
  full: ['bypasspermissions', 'yolo', 'fullaccess', 'dontask', 'autoapprove', 'bypass']
}

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z]/g, '')

/** The mode for `access`; null when the agent has none like it. `known`: what the catalogue says. */
export function modeFor(access: Permission, { values }: SessionOption, known: Partial<Record<Permission, string>>): string | null {
  if (access === 'cli' || access === 'inherit') return null
  const own = known[access]
  if (own !== undefined && values.includes(own)) return own
  return MODES[access].map((name) => values.find((value) => plain(value) === name)).find((value) => value !== undefined) ?? null
}

/**
 * The model `wanted` among the ones offered, and the level its name has. Antigravity lists `gemini-4-neon-high` where it is asked for its
 * models, and offers `gemini-4-neon` with a level of its own in a session.
 */
export function modelFor(wanted: string, model: SessionOption, effort: SessionOption | undefined): { value: string; level: string | null } {
  if (model.values.includes(wanted)) return { value: wanted, level: null }
  for (const value of model.values) {
    const level = wanted.startsWith(`${value}-`) ? wanted.slice(value.length + 1) : null
    if (level && effort?.values.includes(level)) return { value, level }
  }
  return { value: wanted, level: null }
}
