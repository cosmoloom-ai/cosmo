import { bool, fields, num, oneOf } from '../util/fields'

/** Bounds of a rule's days. */
export const MIN_DAYS = 1
export const MAX_DAYS = 3650

/** Which local files keep a worktree: only uncommitted work, or ignored files such as `.env` too. */
export type KeepWhen = 'uncommitted' | 'any_local_files'

interface AfterDays {
  enabled: boolean
  after_days: number
}

export interface Rules {
  merged: { enabled: boolean }
  /** Days count from the worktree's last use. */
  unchanged: AfterDays
  inactive: AfterDays
  keep_when: KeepWhen
}

const clampDays = ({ enabled, after_days }: AfterDays): AfterDays =>
  ({ enabled, after_days: Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.trunc(after_days) || MIN_DAYS)) })

/** Days that are no number throw: guessing fewer would remove more. */
function afterDays(raw: unknown, days: number): AfterDays {
  const f = fields(raw)
  // `afterDays`: files written before 0.2, as `keepWhen` and `any-local-files`.
  const given = f.after_days ?? f.afterDays
  return { enabled: bool(f.enabled, false), after_days: given === undefined ? days : num(given) }
}

export const Rules = {
  default: (): Rules => Rules.from(undefined),

  /** `unknown` stands for a `keep_when` of a newer version; without it such rules throw. */
  from(raw: unknown, unknown?: KeepWhen): Rules {
    const f = fields(raw)
    const keep = f.keep_when ?? f.keepWhen ?? 'any_local_files'
    return Rules.normalized({
      merged: { enabled: bool(fields(f.merged).enabled, false) },
      unchanged: afterDays(f.unchanged, 3),
      inactive: afterDays(f.inactive, 30),
      keep_when: oneOf(keep === 'any-local-files' ? 'any_local_files' : keep, ['uncommitted', 'any_local_files'], unknown)
    })
  },

  anyEnabled: ({ merged, unchanged, inactive }: Rules): boolean => merged.enabled || unchanged.enabled || inactive.enabled,

  /** With the days inside their bounds. */
  normalized: (rules: Rules): Rules => ({ ...rules, unchanged: clampDays(rules.unchanged), inactive: clampDays(rules.inactive) })
}

/** What a project says about cleanup; without a file it is `global`. */
export type ProjectPolicy = { use: 'global' } | { use: 'off' } | { use: 'custom'; rules: Rules }

export const ProjectPolicy = {
  /** What cannot be read is `off`: a damaged or newer file never lets more be removed. */
  from(raw: unknown): ProjectPolicy {
    if (raw === undefined || raw === null) return { use: 'global' }
    try {
      const f = fields(raw)
      const use = f.use ?? f.mode
      if (use === 'global') return { use }
      if (use === 'custom' && f.rules !== undefined) return { use, rules: Rules.from(f.rules) }
    } catch {
      // Said above.
    }
    return { use: 'off' }
  }
}

/** Where the rules in force for a project come from. */
export type Source = 'global' | 'project_off' | 'project_custom'

export interface Policy {
  source: Source
  rules: Rules
}

/** The rules in force for a project. */
export function resolve(global: Rules, project: ProjectPolicy): Policy {
  if (project.use === 'global') return { source: 'global', rules: global }
  return project.use === 'off' ? { source: 'project_off', rules: global } : { source: 'project_custom', rules: Rules.normalized(project.rules) }
}
