/** `subscription`: the login the CLI already has. `api_key`: a key from the system keychain. */
export type AuthMode = 'subscription' | 'api_key'

/** Reasoning levels several CLIs have, lowest first: what a level of one means for a model of another. */
const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'persistent', 'max', 'ultra'] as const

/**
 * How hard a model thinks: `default` is the agent's own setting (no flag), else a level. Which levels there are is up to the CLIs, model by
 * model. One that is not in `LEVELS` is kept by the CLI's own name.
 */
export type Effort = 'default' | (typeof LEVELS)[number] | (string & {})

/** Names some CLIs use for a level. */
const EFFORT_ALIASES: Partial<Record<string, Effort>> = { none: 'off', min: 'minimal' }
/** A word, and never something a CLI could take for a flag. */
const LEVEL_NAME = /^[a-z0-9][\w.-]{0,40}$/i

/**
 * How much an agent may do without asking, from least to most.
 * `inherit` (members only): the leader's. `plan`: reads and plans. `cli`: no flag, the agent's own settings.
 * `auto`: edits files, asks before anything risky. `full`: everything, no prompts.
 */
const PERMISSIONS = ['inherit', 'plan', 'cli', 'auto', 'full'] as const
export type Permission = (typeof PERMISSIONS)[number]

const isPermission = (value: unknown): value is Permission => PERMISSIONS.includes(value as Permission)

export const AuthMode = {
  default: (): AuthMode => 'subscription',
  from: (raw: unknown): AuthMode => (raw === 'api_key' ? 'api_key' : 'subscription')
}

export const Effort = {
  LEVELS: LEVELS as readonly Effort[],
  default: (): Effort => 'default',
  /** A saved value. */
  from: (raw: unknown): Effort => (typeof raw === 'string' && LEVEL_NAME.test(raw) ? raw : 'default'),
  /** The level a CLI's own name stands for; null: it is no name of a level. */
  fromLevel(name: string): Effort | null {
    const word = name.toLowerCase()
    const level = EFFORT_ALIASES[word] ?? word
    return LEVEL_NAME.test(level) && level !== 'default' ? level : null
  },
  /** How high a level is among those known; -1: nobody knows. */
  rank: (effort: Effort): number => LEVELS.indexOf(effort as (typeof LEVELS)[number]),
  /** Beyond `high`: an agent without such a level runs at its highest. */
  isAboveHigh: (effort: Effort): boolean => Effort.rank(effort) > LEVELS.indexOf('high'),
  /** Its text's key in the locales. */
  key: (effort: Effort): string => `effort.${effort}`,
  /** What it is called where no text is: `very-deep` → `Very deep`. */
  plainName: (effort: Effort): string => (effort.charAt(0).toUpperCase() + effort.slice(1)).replace(/[-_]+/g, ' ')
}

export const Permission = {
  LEADER: ['cli', 'plan', 'auto', 'full'] as readonly Permission[],
  MEMBER: ['inherit', 'cli', 'plan', 'auto', 'full'] as readonly Permission[],
  default: (): Permission => 'cli',
  /** A saved value; one from a newer Cosmo reads as the default, which grants no more than the agent's own settings. */
  from: (raw: unknown): Permission => (isPermission(raw) ? raw : 'cli'),
  /** Its text's key in the locales. */
  key: (permission: Permission): string => `perm.${permission}`,
  /** A member never gets more than the session that started it. */
  clampTo(permission: Permission, leader: Permission): Permission {
    if (permission === 'inherit') return leader
    return PERMISSIONS.indexOf(permission) > PERMISSIONS.indexOf(leader) ? leader : permission
  }
}
