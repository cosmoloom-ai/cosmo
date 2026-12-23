import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config/dir'
import { type Explained, explainWith } from './detect/explain'
import type { Screen } from './detect/places'
import { RuleSet } from './detect/rules'
import { resourceText } from './resources_dir'
import { reason } from './util/paths'

/**
 * Reading an agent's state off its terminal screen.
 *
 * Every agent Cosmo knows has a rule set (`resources/detect/<agent>.toml`): rules that each say "when the screen looks
 * like this, the agent is working / waiting for the user / idle". A rule's `when` is a small boolean expression
 * (`detect/expr.ts`) over parts of the screen (`detect/places.ts`):
 *
 *     agent = "claude"
 *     names = ["claude-code"]
 *     revision = "2026.12.11"
 *
 *     [[rule]]
 *     id = "permission-dialog"
 *     state = "blocked"        # working | blocked | idle | hold | unsure
 *     rank = 80                # the matching rule with the highest rank wins
 *     shows = true             # the screen itself shows that state
 *     in = "tail(12)"          # where tests without a place look (default: screen)
 *     when = 'has "do you want to proceed?" and line /^\s*❯?\s*1\.\s*Yes/'
 *
 * `hold`: the screen says nothing about the state (a transcript viewer, a picker), so the terminal keeps what it had.
 * `unsure` wins over lower rules but leaves the decision to the terminal's other signals. No match: no verdict at all.
 *
 * A local file `<config>/screen-rules/<agent>.toml` replaces the built-in set of that agent. One that cannot be read or
 * compiled, or is written for another agent, is ignored with a warning. Files are read when their agent is first asked
 * about and again after `reload` (`cosmo agent manifests --reload`).
 */

export { type Explained, explainText, NO_RULE_MATCHED } from './detect/explain'
export type { Screen } from './detect/places'
export { type Checked, RuleSet, type State, type Verdict } from './detect/rules'

/** The agents with a built-in set and the ids they have in Cosmo's catalogue (`AgentSpec.id`). */
const BUILT_IN: Record<string, { file: string; ids: string[] }> = {
  agy: { file: 'antigravity', ids: ['antigravity'] },
  amp: { file: 'amp', ids: ['amp'] },
  claude: { file: 'claude', ids: ['claude_code', 'claude_agent_teams'] },
  cline: { file: 'cline', ids: ['cline'] },
  codex: { file: 'codex', ids: ['codex'] },
  copilot: { file: 'copilot', ids: ['copilot'] },
  cursor: { file: 'cursor', ids: ['cursor'] },
  devin: { file: 'devin', ids: ['devin'] },
  droid: { file: 'droid', ids: ['droid'] },
  gemini: { file: 'gemini', ids: ['gemini'] },
  grok: { file: 'grok', ids: ['grok'] },
  hermes: { file: 'hermes', ids: ['hermes'] },
  kilo: { file: 'kilo', ids: ['kilocode'] },
  kimi: { file: 'kimi', ids: ['kimi'] },
  kiro: { file: 'kiro', ids: ['kiro'] },
  letta: { file: 'letta', ids: [] },
  maki: { file: 'maki', ids: [] },
  muse: { file: 'muse', ids: ['muse'] },
  opencode: { file: 'opencode', ids: ['opencode', 'opencode2'] },
  pi: { file: 'pi', ids: ['pi'] },
  qodercli: { file: 'qodercli', ids: ['qoder', 'qoder_cn'] },
  qwen: { file: 'qwen', ids: ['qwen_code'] },
}

const LABELS = Object.keys(BUILT_IN)

/** An agent's active rules. */
export interface Active {
  agent: string
  rules: RuleSet
  /** `built-in`, or the path of the local file. */
  origin: string
  /** Why a local file was not used. */
  warning: string | null
}

const builtIns = new Map<string, RuleSet>()
const actives = new Map<string, Active>()

/** The built-in set of an agent label or one of its other names. */
export function builtIn(label: string): RuleSet | null {
  if (!Object.hasOwn(BUILT_IN, label)) return LABELS.map((l) => builtIn(l)!).find((s) => s.names.includes(label)) ?? null
  let set = builtIns.get(label)
  if (!set) builtIns.set(label, (set = RuleSet.compile(resourceText(`detect/${BUILT_IN[label]!.file}.toml`))))
  return set
}

/** The agent label of a Cosmo catalogue id. */
export const catalogueLabel = (agentId: string): string | null => LABELS.find((l) => BUILT_IN[l]!.ids.includes(agentId)) ?? null

/** The folder local rule files are read from. */
export const overrideDir = (): string => path.join(configDir(), 'screen-rules')

/** Read the local files again. Returns every agent's active rules. */
export function reload(): Active[] {
  actives.clear()
  return list()
}

/** Every agent's active rules, sorted by agent. */
export const list = (): Active[] => LABELS.map((l) => active(l)!)

/** The active rules for an agent label or one of its other names. */
export function active(label: string): Active | null {
  const shipped = builtIn(label)
  if (!shipped) return null
  let found = actives.get(shipped.agent)
  if (!found) actives.set(shipped.agent, (found = localOr(shipped)))
  return found
}

function localOr(shipped: RuleSet): Active {
  const { agent } = shipped
  const file = path.join(overrideDir(), `${agent}.toml`)
  const unused = (why: string): Active => ({ agent, rules: shipped, origin: 'built-in', warning: `${file} was not used: ${why}` })
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { agent, rules: shipped, origin: 'built-in', warning: null }
    return unused(`it could not be read (${reason(e)})`)
  }
  try {
    const rules = RuleSet.compile(text)
    return rules.answersTo(agent) ? { agent, rules, origin: file, warning: null } : unused(`it is written for ${rules.agent}, not ${agent}`)
  } catch (e) {
    return unused(`it does not compile (${(e as Error).message})`)
  }
}

/** The set to read with now for one picked earlier: a local file may have been edited since. */
export const latest = (set: RuleSet): RuleSet => forLabel(set.agent) ?? set

/** The active rules for an agent label (`claude`, `agy`). */
export const forLabel = (label: string): RuleSet | null => active(label)?.rules ?? null

/** The active rules for a Cosmo catalogue id. */
export function forAgent(agentId: string): RuleSet | null {
  const label = catalogueLabel(agentId)
  return label === null ? null : forLabel(label)
}

/** Why `label`'s screen reads as it does. */
export const explain = (label: string, screen: Screen): Explained =>
  explainWith(active(label), label, { ...screen, text: screen.text.replaceAll('\r\n', '\n') })
