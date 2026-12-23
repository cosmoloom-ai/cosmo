import type { Effort } from './choices'
import { ModelEntry } from './model_entry'

// Antigravity lists a model once per effort level (`gemini-4-neon-low`, `…-high`). Pickers show one row per family, and the
// effort picker chooses the level.

/** agy's effort levels, lowest first. */
const LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const rank = (level: string): number => LEVELS.indexOf(level)

const EFFORT_WORDS: Partial<Record<Effort, string>> = {
  off: 'none',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  persistent: 'max',
  max: 'max',
  ultra: 'max'
}

interface Levelled {
  entry: ModelEntry
  family: string
  /** `-`, or `:` in gateway ids. */
  separator: string
  level: string
}

/** `gemini-4-neon-high` is the family `gemini-4-neon` at `high`. */
function levelled(entry: ModelEntry): Levelled | null {
  const at = Math.max(entry.id.lastIndexOf('-'), entry.id.lastIndexOf(':'))
  const level = entry.id.slice(at + 1)
  return at > 0 && LEVELS.includes(level) ? { entry, family: entry.id.slice(0, at), separator: entry.id[at]!, level } : null
}

/** `Gemini 4 Neon (High)` → `Gemini 4 Neon`. */
function familyLabel({ entry: { label }, separator, level }: Levelled): string {
  const bracket = label.endsWith(')') ? label.lastIndexOf(' (') : -1
  if (bracket >= 0) return label.slice(0, bracket)
  const suffix = separator + level
  return label.endsWith(suffix) ? label.slice(0, -suffix.length) : label
}

/** The picker's rows: a family listed at two or more levels becomes one row that offers those levels. */
export function familyRows(models: ModelEntry[]): ModelEntry[] {
  const ids = new Set(models.map((model) => model.id))
  const families = new Map<string, Levelled[]>()
  const familyOf = new Map<ModelEntry, Levelled[]>()
  for (const model of models) {
    const member = levelled(model)
    // An id that is a model of its own cannot also stand for its family.
    if (!member || (member.separator === '-' && ids.has(member.family))) continue
    const key = member.family + member.separator
    const members = families.get(key) ?? []
    families.set(key, members)
    members.push(member)
    familyOf.set(model, members)
  }
  const rows = new Map<string, ModelEntry>()
  for (const model of models) {
    const members = familyOf.get(model) ?? []
    const row = members.length < 2 ? model : {
      ...ModelEntry.new_(members[0]!.family, familyLabel(members[0]!)),
      efforts: members.map((member) => member.level).sort((a, b) => rank(a) - rank(b))
    }
    if (!rows.has(row.id)) rows.set(row.id, row)
  }
  return [...rows.values()]
}

/**
 * The `--model` and `--effort` values of a run. A family row runs the listed id of the chosen level (with no effort: the first
 * listed one) and never asks for more than the family's highest level; a level the family lacks runs the family with `--effort`.
 * An id of one level picked with another runs as its family, so agy does not ignore the effort.
 */
export function antigravityLaunch(listed: ModelEntry[], model: string | null, effort: Effort): { model: string | null; level: string | null } {
  const word = EFFORT_WORDS[effort] ?? null
  if (!model) return { model: null, level: word }
  const members = listed.map(levelled).filter((member) => member?.separator === '-') as Levelled[]
  const isFamily = !listed.some((entry) => entry.id === model) && members.some((member) => member.family === model)
  const own = isFamily ? null : levelled(ModelEntry.new_(model))
  const family = isFamily ? model : own?.separator === '-' ? own.family : null
  if (!family) return { model, level: word }

  const levels = members.filter((member) => member.family === family)
  const top = levels.reduce<string | null>((highest, { level }) => (highest === null || rank(level) > rank(highest) ? level : highest), null)
  const level = word && top && rank(word) > rank(top) ? top : word
  if (own) return { model: level === null || level === own.level ? model : family, level }
  const run = level === null ? levels[0] : levels.find((member) => member.level === level)
  return { model: run?.entry.id ?? model, level }
}
