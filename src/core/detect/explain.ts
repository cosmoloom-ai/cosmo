import type { Active } from '../detect'
import type { Screen } from './places'
import type { Checked, State } from './rules'

/** The reason given when a known agent's screen matched no rule. */
export const NO_RULE_MATCHED = 'no rule matched: a known agent reads as idle'

interface Winner {
  id: string
  rank: number
  state: string
  when: string
}

/** Why a screen reads as it does (`cosmo agent explain --json`). */
export interface Explained {
  agent: string
  verdict: State
  rules: { origin: string; revision: string | null } | null
  winner: Winner | null
  shows: boolean
  hold: boolean
  fallback: string | null
  warning: string | null
  checked: (Winner & { hit: boolean; seen: Checked['seen'] })[]
  /** Added by the terminal: what settled the state when it was not the rules. */
  decided_by?: string
  report?: { source: string; state: string }
  screen_skipped?: string
}

const summary = (c: Checked): Winner => ({ id: c.rule, rank: c.rank, state: c.hold ? 'hold' : c.state, when: c.when })

/** `rules`: the active rules of `label`, `null` when Cosmo has none for it. */
export function explainWith(rules: Active | null, label: string, screen: Screen): Explained {
  if (!rules) {
    const nothing = { rules: null, winner: null, shows: false, hold: false, fallback: null, checked: [] }
    return { agent: label, verdict: 'unknown', ...nothing, warning: `Cosmo has no screen rules for ${label}` }
  }
  const checked = rules.rules.checkAll(screen)
  const winner = checked.filter((c) => c.hit).reduce<Checked | null>((best, c) => (best && best.rank >= c.rank ? best : c), null)
  return {
    agent: rules.agent,
    verdict: winner?.state ?? 'idle',
    rules: { origin: rules.origin, revision: rules.rules.revision },
    winner: winner && summary(winner),
    shows: winner?.shows ?? false,
    hold: winner?.hold ?? false,
    fallback: winner ? null : NO_RULE_MATCHED,
    warning: rules.warning,
    checked: checked.map((c) => ({ ...summary(c), hit: c.hit, seen: c.seen })),
  }
}

/** An explanation as text; `verbose` lists every rule checked. */
export function explainText(e: Explained, verbose: boolean): string {
  const out = [`agent: ${e.agent}`, `verdict: ${e.verdict}${e.decided_by ? `  (decided by ${e.decided_by})` : ''}`]
  if (e.report) out.push(`reported by ${e.report.source}: ${e.report.state}`)
  out.push(e.rules ? `rules: ${e.rules.origin} (revision ${e.rules.revision ?? '-'})` : 'rules: none')
  if (e.winner) {
    const { id, rank, state, when } = e.winner
    out.push(`winner: ${id}  rank ${rank} → ${state}`, `  when: ${when}`)
    const seen = e.checked.find((c) => c.id === id)?.seen[0]
    if (seen) out.push(`  saw: ${JSON.stringify(seen.excerpt)}`)
  } else out.push('winner: none')
  for (const key of ['fallback', 'screen_skipped', 'warning'] as const) if (e[key]) out.push(`${key}: ${e[key]}`)
  if (verbose) {
    const yes = (b: boolean): string => (b ? 'yes' : 'no')
    out.push(`shows: ${yes(e.shows)}  hold: ${yes(e.hold)}`)
    if (e.checked.length) out.push('checked:', ...e.checked.map((c) => `  ${c.hit ? '+' : '-'} ${c.id}  rank ${c.rank}  ${c.state}`))
  }
  return out.join('\n')
}
