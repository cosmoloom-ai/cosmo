import type { AgentKind, Effort, Permission } from '../providers'

/**
 * How an agent's own terminal UI changes model, effort or permission mode while it runs. Cosmo types these into the
 * agent; one without them gets the new setting when its session resumes.
 */
export interface LiveControls {
  /** Slash command that switches the model; `{model}` is replaced. */
  model_command: string | null
  /** Slash command that sets the reasoning effort; `{effort}` is replaced (`effortWord`). */
  effort_command: string | null
  effort_keys: EffortKeys | null
  mode_cycle: ModeCycle | null
}

/** Keys that lower and raise the effort one step among the running model's levels; the footer shows the level after the model's name. */
export interface EffortKeys {
  lower: string
  raise: string
}

/** The key that steps through the permission modes, and what the footer shows for each (lower case). */
export interface ModeCycle {
  key: string
  /** A mode that shows nothing is the agent's plain default, `cli`. */
  markers: readonly (readonly [Permission, string])[]
}

export const ModeCycle = {
  /** The mode the agent's footer shows. */
  current(cycle: ModeCycle, screen: readonly string[]): Permission {
    const footer = lastLines(screen, 6).join('\n').toLowerCase()
    return cycle.markers.find(([, marker]) => footer.includes(marker))?.[0] ?? 'cli'
  },

  /** Whether the mode can be told from the screen. */
  knows: (cycle: ModeCycle, mode: Permission): boolean => mode === 'cli' || cycle.markers.some(([m]) => m === mode)
}

const CLAUDE: LiveControls = {
  model_command: '/model {model}',
  effort_command: '/effort {effort}',
  effort_keys: null,
  mode_cycle: {
    // Shift+Tab: default, accept edits, plan (and bypass permissions when started with it).
    key: '\x1b[Z',
    markers: [
      ['plan', 'plan mode on'],
      ['auto', 'accept edits on'],
      ['full', 'bypass permissions on']
    ]
  }
}

const NONE: LiveControls = { model_command: null, effort_command: null, effort_keys: null, mode_cycle: null }
// Alt+, and Alt+.
const CODEX: LiveControls = { ...NONE, effort_keys: { lower: '\x1b,', raise: '\x1b.' } }

export function liveControls(kind: AgentKind): LiveControls {
  return kind === 'claude_code' ? CLAUDE : kind === 'codex' ? CODEX : NONE
}

/** An effort level as Claude Code's `/effort` takes it: `auto` is the model's own default. */
export function effortWord(effort: Effort): string {
  return effort === 'default' ? 'auto' : effort === 'off' ? 'none' : effort
}

/**
 * The effort level the footer shows right after one of `names` (the model's name and id). Only the last two lines count:
 * the conversation above may name the model too. Codex shows `default` before a level is set.
 */
export function footerEffort(screen: readonly string[], names: readonly string[]): string | null {
  const known = names.map((n) => n.trim()).filter(Boolean)
  if (known.length === 0) return null
  const either = known.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const level = new RegExp(`(?<![\\p{L}\\p{N}.-])(?:${either}) ([\\p{L}\\p{N}_-]+)`, 'iu')
  for (const line of lastLines(screen, 2).reverse()) {
    const found = level.exec(line)
    if (found) return found[1]!.toLowerCase()
  }
  return null
}

/** The last `count` lines with something on them. */
function lastLines(screen: readonly string[], count: number): string[] {
  return screen.filter((l) => l.trim() !== '').slice(-count)
}
