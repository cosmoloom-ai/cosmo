import { newId, now } from './model'
import type { Store } from './store'
import { fields, listOf, num, optNum, optStr, str, strs } from './util/fields'
import { removeWhere } from './util/lists'

/**
 * Decision gates: a question that holds a task up until someone answers it. The first answer wins; another one later is a
 * conflict (the same again is fine). The app, a coordinator and the workers all write `.cosmo/gates.json`; open gates
 * show in the Inbox, where the user can answer them too.
 */
export interface Gate {
  id: string
  /** The task it holds up, if any. */
  task: string | null
  question: string
  /** The allowed answers; none: any text. */
  options: string[]
  /** Who asked (a role), and from which run. */
  from: string
  run_id: string | null
  created: number
  answer: string | null
  resolved_by: string | null
  resolved: number | null
}

export const Gate = {
  from(raw: unknown): Gate {
    const f = fields(raw)
    return {
      id: str(f.id, ''),
      task: optStr(f.task),
      question: str(f.question, ''),
      options: strs(f.options),
      from: str(f.from, ''),
      run_id: optStr(f.run_id),
      created: num(f.created, 0),
      answer: optStr(f.answer),
      resolved_by: optStr(f.resolved_by),
      resolved: optNum(f.resolved)
    }
  },
  isOpen: (gate: Gate): boolean => gate.answer === null
}

export type ResolveFailure = 'not_found' | 'invalid_answer' | 'answer_conflict'

export class ResolveError extends Error {
  constructor(
    readonly kind: ResolveFailure,
    message: string
  ) {
    super(message)
    this.name = 'ResolveError'
  }
}

const FILE = 'gates.json'
const read = listOf(Gate.from)
/** Answered gates go after this. */
const KEEP_SECS = 30 * 86_400

export const load = (store: Store): Gate[] => store.readJson(FILE, read)

export function create(store: Store, task: string | null, question: string, options: string[], from: string, runId: string | null): Gate {
  if (!question.trim()) throw new Error('the question is empty')
  const gate: Gate = {
    id: newId('gate'),
    task,
    question: question.trim(),
    options: options.map((option) => option.trim()).filter(Boolean),
    from,
    run_id: runId,
    created: now(),
    answer: null,
    resolved_by: null,
    resolved: null
  }
  store.updateJson(FILE, read, (all) => {
    removeWhere(all, (old) => old.resolved !== null && old.resolved < now() - KEEP_SECS)
    all.push(gate)
  })
  return gate
}

/** Answer a gate. Throws `ResolveError`. */
export function resolve(store: Store, id: string, answer: string, by: string): Gate {
  return store.updateJson(FILE, read, (all) => {
    const gate = all.find((g) => g.id === id)
    if (!gate) throw new ResolveError('not_found', 'no such gate')
    const given = answer.trim()
    const chosen = gate.options.length === 0 ? given : gate.options.find((option) => option.toLowerCase() === given.toLowerCase())
    if (chosen === undefined) throw new ResolveError('invalid_answer', `answer with one of: ${gate.options.join(', ')}`)
    if (gate.answer === null) Object.assign(gate, { answer: chosen, resolved_by: by, resolved: now() })
    else if (gate.answer !== chosen) throw new ResolveError('answer_conflict', `answer_conflict: already resolved as \`${gate.answer}\``)
    return gate
  })
}
