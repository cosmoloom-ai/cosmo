/** Starting from a project that has code already: an agent reads it and writes the intent and the requirements. */

import { listFiles } from '../manifest/scan'
import { now } from '../model'
import type { Store } from '../store'
import { type Fields, str } from '../util/fields'
import { intent, saveIntent } from './intent'
import { jsonObject } from './reply'
import { putRequirements, requirements } from './requirements'
import { state, updateState } from './state'

const CODE =
  /\.(rs|tsx?|jsx?|mjs|py|go|java|kts?|swift|c|cc|cpp|hp?p?|cs|rb|php|scala|dart|vue|svelte|exs?|erl|hs|lua|zig|v|sv|vhdl?|ipynb|mm|fs|clj|elm)$/i

/** Whether to offer it: there is code, but neither an intent nor requirements, and the user did not decline. */
export async function offerAnalysis(store: Store, root: string): Promise<boolean> {
  const st = state(store)
  if (st.analysis_dismissed || st.analysed_at || intent(store).trim() || requirements(store).length) return false
  return hasCode(root)
}

export const hasCode = async (root: string): Promise<boolean> => (await listFiles(root)).some((file) => CODE.test(file))

export const analysisPrompt = (): string => `Analyse the existing software project in the current folder. Read it; do not change any file.

Inventory first: languages and frameworks, entry points, modules, data layer, interfaces (routes, commands, events), UI, tests. Skip dependencies, build output and generated files; on a large repository read the entry points and representative files.

Then reverse-engineer:
1. the intent: what the product is, for whom, its main capabilities and what is clearly unfinished (Markdown, under 250 words);
2. the requirements the code implements today (IEEE 29148 style), plus Should/Could ones for obvious gaps.

Return ONLY one JSON object, no prose, no code fences:
{"intent":"markdown","requirements":[{"kind":"functional"|"non_functional","priority":"must"|"should"|"could"|"wont","text":"The system shall ...","acceptance":"one checkable criterion per line"}]}
`

/** Saves the answer; how many requirements there are then. An intent the user wrote meanwhile stays. */
export function applyAnalysis(store: Store, reply: string): number {
  const found = jsonObject(reply, ['intent', 'requirements'])
  const text = str(found.intent, '').trim()
  const drafts = (Array.isArray(found.requirements) ? found.requirements : []).filter((r): r is Fields => typeof r === 'object' && r !== null)
  if (!text && !drafts.length) throw new Error('the analysis came back empty')
  if (text && !intent(store).trim()) saveIntent(store, text)
  const count = drafts.length ? putRequirements(store, drafts) : requirements(store).length
  updateState(store, (s) => {
    s.analysed_at = now()
  })
  return count
}
