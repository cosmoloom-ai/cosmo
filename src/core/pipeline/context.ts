/** What every prompt of the design flow says about the project, and whether what was made from it is still up to date. */

import { Manifest, load } from '../manifest'
import * as platform from '../manifest/platform'
import { now } from '../model'
import type { Store } from '../store'
import * as tasks from '../tasks'
import { intent } from './intent'
import { requirements, requirementsText } from './requirements'
import { PipelineState, digest, updateState } from './state'
import type { Step } from './steps'

/** The platform the manifest fixed, or a word against guessing one. */
export const platformSection = (store: Store): string => platform.brief(platform.platforms(store)) || `${platform.NO_GUESS}\n`

/** Headings one level further down. */
const deeper = (markdown: string): string => markdown.replace(/^(#{2,5}) /gm, '#$1 ')

/** The intent, the requirements, the target platform and the rules of the manifest, for everything that is generated: agents design for what the user chose, not for a guess. */
export function designContext(store: Store): string {
  const text = intent(store)
  const reqs = requirements(store)
  const list = reqs.map((r) => `- ${r.id} [${r.priority[0]!.toUpperCase()}${r.priority.slice(1)}] ${r.text}\n`).join('')
  const rules = Manifest.promptFor(load(store), `${text}\n${requirementsText(reqs)}`, [])
  return `### Intent\n${text.trim()}\n\n### Requirements\n${list}\n${deeper(platformSection(store))}${rules ? `\n${deeper(rules)}` : ''}`
}

// ---- up to date --------------------------------------------------------------

/** `update`: what it was made from changed since. */
export type Fresh = 'new' | 'up_to_date' | 'update'

const fresh = (exists: boolean, madeFrom: string, source: string): Fresh => (!exists ? 'new' : !madeFrom || madeFrom === digest(source) ? 'up_to_date' : 'update')

/** What the optional steps are made from. */
const sources = (store: Store): string => `${intent(store)}\n${requirementsText(requirements(store))}`

export const requirementsFresh = (store: Store, st: PipelineState): Fresh => fresh(requirements(store).length > 0, st.reqs_from, intent(store))
export const tasksFresh = (store: Store, st: PipelineState): Fresh => fresh(tasks.load(store).length > 0, st.tasks_from, requirementsText(requirements(store)))

export function stepFresh(store: Store, st: PipelineState, step: Step): Fresh {
  const { ran_at, ran_from } = PipelineState.step(st, step)
  return fresh(ran_at > 0, ran_from, sources(store))
}

/** Notes that a step ran from the present sources. */
export function markRan(store: Store, step: Step): void {
  const from = digest(sources(store))
  updateState(store, (st) => {
    Object.assign(PipelineState.stepMut(st, step), { enabled: true, ran_from: from, ran_at: now() })
  })
}
