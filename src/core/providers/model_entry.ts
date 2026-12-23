import { bool, fields, list, num, optStr, str, strs } from '../util/fields'
import { labelFromId } from './model_names'

/** A model as pickers show it: `id` goes to the CLI, `label` on screen. */
export interface ModelEntry {
  id: string
  label: string
  /** The reasoning levels this model takes, by its CLI's names, when they differ from model to model. Empty: none listed. */
  efforts: string[]
  /** The level the model runs at when none is set, one of `efforts`. */
  default_effort: string | null
  /** The CLI says this model takes no reasoning level. */
  no_effort: boolean
  /** A session runs on it when no model is chosen. */
  is_default: boolean
}

export const ModelEntry = {
  new_: (id: string, label = labelFromId(id)): ModelEntry => ({ id, label, efforts: [], default_effort: null, no_effort: false, is_default: false }),

  from(raw: unknown): ModelEntry {
    const f = fields(raw)
    return {
      id: str(f.id), label: str(f.label), efforts: strs(f.efforts), default_effort: optStr(f.default_effort), no_effort: bool(f.no_effort, false), is_default: bool(f.is_default, false)
    }
  },

  /** As it is saved: what is not set is left out. */
  toJson: ({ id, label, efforts, default_effort, no_effort, is_default }: ModelEntry): object => ({
    id,
    label,
    ...(efforts.length && { efforts }),
    ...(default_effort && { default_effort }),
    ...(no_effort && { no_effort }),
    ...(is_default && { is_default })
  })
}

/** What an agent's CLI listed last, and when (Unix seconds). */
export interface ListedModels {
  at: number
  models: ModelEntry[]
  /** Each model's reasoning levels were kept: an older listing of an agent whose levels come per model is stale. */
  with_levels: boolean
}

export const ListedModels = {
  from(raw: unknown): ListedModels {
    const f = fields(raw)
    return { at: num(f.at, 0), models: list(f.models, ModelEntry.from), with_levels: bool(f.with_levels, false) }
  },
  toJson: ({ at, models, with_levels }: ListedModels): object => ({ at, models: models.map(ModelEntry.toJson), with_levels })
}

/** The same models with `id` as the default: none of them when it is not listed, and as they are when nobody says one (null). */
export const withDefault = (models: ModelEntry[], id: string | null): ModelEntry[] =>
  id === null ? models : models.map((model) => ({ ...model, is_default: model.id === id }))

/** Without empty ids and repeats (the first one stays). */
export function distinct(models: ModelEntry[]): ModelEntry[] {
  const seen = new Set([''])
  return models.filter(({ id }) => !seen.has(id) && seen.add(id))
}
