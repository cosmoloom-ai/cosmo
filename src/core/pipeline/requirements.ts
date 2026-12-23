/** Requirements (IEEE 29148 style): `.cosmo/requirements.json`, which agents and the user change too. */

import { type Store } from '../store'
import * as tasks from '../tasks'
import { type Fields, fields, listOf } from '../util/fields'
import { intent } from './intent'
import { jsonArray } from './reply'
import { digest, updateState } from './state'
import { type Wording, closest, likeness, wording } from './wording'

export type ReqKind = 'functional' | 'non_functional'

export const ReqKind = {
  all: (): readonly ReqKind[] => ['functional', 'non_functional'],
  key: (kind: ReqKind): string => `flow.${kind}`,
}

/** MoSCoW. */
export type Priority = 'must' | 'should' | 'could' | 'wont'

const PRIORITIES: readonly Priority[] = ['must', 'should', 'could', 'wont']

export const Priority = {
  all: (): readonly Priority[] => PRIORITIES,
  key: (priority: Priority): string => `flow.${priority}`,
}

export interface Requirement {
  /** `R-001`, for good: never given to another requirement. */
  id: string
  kind: ReqKind
  priority: Priority
  text: string
  /** Acceptance criteria, one a line. */
  acceptance: string
}

/** Text where an agent may have written a number or a list. */
const textOf = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : Array.isArray(v) ? v.map(textOf).filter(Boolean).join('\n') : '')
const word = (v: unknown): string => textOf(v).toLowerCase().replace(/[^a-z]/g, '')

export const Requirement = {
  default: (): Requirement => ({ id: '', kind: 'functional', priority: 'must', text: '', acceptance: '' }),
  from: (raw: unknown): Requirement => {
    const f: Fields = fields(raw)
    return {
      id: textOf(f.id),
      kind: word(f.kind) === 'nonfunctional' ? 'non_functional' : 'functional',
      priority: PRIORITIES.find((p) => word(f.priority).startsWith(p)) ?? 'must',
      text: textOf(f.text),
      acceptance: textOf(f.acceptance),
    }
  },
}

// ---- the file ----------------------------------------------------------------

const FILE = 'requirements.json'
const read = listOf(Requirement.from)

export const requirements = (store: Store): Requirement[] => store.readJson(FILE, read)

/** Changes the list as it is on disk now; never write back one read earlier. */
export const updateRequirements = <R>(store: Store, change: (all: Requirement[]) => R): R => store.updateJson(FILE, read, change)

/** Adds what the user typed. One with the same text is there once: the answer is then that one. */
export function addRequirement(store: Store, text: string): Requirement {
  const used = idsInTasks(store)
  return updateRequirements(store, (all) => {
    const same = wording(text).text
    const known = all.find((r) => wording(r.text).text === same)
    if (known) return known
    const added = { ...Requirement.default(), id: newIds(all, used)(), text: text.trim() }
    all.push(added)
    return added
  })
}

/** Ids that tasks name: also one whose requirement is gone would tie its tasks to a new one. */
const idsInTasks = (store: Store): string[] => tasks.load(store).flatMap((t) => t.requirements)

/** Gives one id after the other, above every number in use. Longer numbers are dates or keys of another system. */
function newIds(reqs: readonly Requirement[], used: readonly string[]): () => string {
  const numbers = [...reqs.map((r) => r.id), ...used].map((id) => /(?<!\d)\d{1,6}(?!\d)/.exec(id)?.[0])
  let last = numbers.reduce((max, n) => Math.max(max, Number(n ?? 0)), 0)
  return () => `R-${String(++last).padStart(3, '0')}`
}

/** What the optional steps and the tasks are made from; its digest is stored, so the form stays. */
export const requirementsText = (all: readonly Requirement[]): string =>
  JSON.stringify(all.map(({ id, kind, priority, text, acceptance }) => ({ id, kind, priority, text, acceptance })))

/** The ids no task covers. */
export function uncovered(reqs: readonly Requirement[], all: readonly tasks.Task[]): string[] {
  const covered = new Set(all.flatMap((t) => t.requirements))
  return reqs.filter((r) => r.priority !== 'wont' && !covered.has(r.id)).map((r) => r.id)
}

// ---- deriving them -----------------------------------------------------------

/** A text named by its id may have changed this much and still be the same requirement. */
const REFINED = 0.5

/**
 * New requirements in place of the `existing`. One that says the same as an existing one, or refines the one it names, keeps that id; the
 * others get new ones (above those in `used` too).
 */
export function mergeRequirements(existing: readonly Requirement[], generated: readonly Requirement[], used: readonly string[] = []): Requirement[] {
  const free = new Map(existing.map((req) => [req.id, { req, wording: wording(req.text) }]))
  const nextId = newIds(existing, used)
  const seen = new Set<string>()
  const out: Requirement[] = []
  for (const draft of generated) {
    const words = wording(draft.text)
    if (!words.text || seen.has(words.text)) continue
    seen.add(words.text)
    const known = match(free, draft, words)
    if (known) free.delete(known.id)
    out.push({ ...draft, id: known?.id ?? nextId(), acceptance: draft.acceptance || (known?.acceptance ?? '') })
  }
  return out
}

function match(free: ReadonlyMap<string, { req: Requirement; wording: Wording }>, draft: Requirement, words: Wording): Requirement | null {
  const named = free.get(draft.id.trim())
  const same = closest(free.values(), words)
  // The one it names, unless another says it better.
  if (named && likeness(named.wording, words) >= (same ? likeness(same.wording, words) : REFINED)) return named.req
  return same?.req ?? null
}

/** Asks for requirements by the intent. `platform` is the `platformSection`, `rules` the manifest. */
export function requirementsPrompt(intent: string, platform: string, rules: string, existing: readonly Requirement[]): string {
  const current = existing.length
    ? `\n## Current requirements\nKeep the id of every requirement that still applies (you may refine its text), drop the ones the intent no longer supports, and add new ones without an id.\n${JSON.stringify(existing, null, 2)}\n`
    : ''
  return `You are a requirements engineer. Derive software requirements (IEEE 29148 style) from the user's intent below.

Return ONLY a JSON array, no prose, no code fences. Each element:
{"id":"R-001","kind":"functional"|"non_functional","priority":"must"|"should"|"could"|"wont","text":"The system shall ...","acceptance":"one checkable criterion per line"}

Each requirement is singular, unambiguous and verifiable. 6–20 requirements. Use MoSCoW honestly: not everything is a Must.

Write the requirements for the target platform below; a requirement about another platform only when the intent asks for one.

## Intent
${intent}
${current}
${platform}
## Manifest (for non-functional requirements)
${rules}
`
}

/** Takes an answer to `requirementsPrompt` into the list; how many there are then. */
export const applyRequirements = (store: Store, reply: string): number => putRequirements(store, jsonArray(reply))

/** Merges drafts into the list and notes the intent they were made from. */
export function putRequirements(store: Store, drafts: readonly Fields[]): number {
  const used = idsInTasks(store)
  const count = updateRequirements(store, (all) => {
    const merged = mergeRequirements(all, drafts.map(Requirement.from), used)
    // An answer without a single requirement is no reason to drop them all.
    if (!merged.length && all.length) throw new Error('no requirements in the reply')
    all.splice(0, all.length, ...merged)
    return merged.length
  })
  const from = digest(intent(store))
  updateState(store, (s) => {
    s.reqs_from = from
  })
  return count
}
