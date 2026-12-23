import { Decision, write } from '../core/coordinator'
import * as gates from '../core/gates'
import { Usage } from './command'
import { commaList, type Context, type Words } from './context'
import { waitFor } from './wait'

// Decisions that hold a task up, and a coordinator's answers to its workers' permission prompts.

function print(c: Context, gate: gates.Gate): void {
  const state = gate.answer === null ? 'open' : `resolved: ${gate.answer}`
  const options = gate.options.length ? `  [${gate.options.join(' / ')}]` : ''
  c.say(`${gate.id}  ${state}  ${gate.question}${options}${gate.task === null ? '' : `  (task ${gate.task})`}`)
}

export function create(c: Context, a: Words & { question: string | null; task: string | null; options: string | null }): void {
  const question = a.question ?? a.words.join(' ')
  if (!question.trim()) throw new Usage()
  const gate = gates.create(c.store, a.task, question, commaList(a.options ?? ''), c.role, c.run)
  c.answer(gate, () => c.say(gate.id))
}

export function resolve(c: Context, { words: [id, ...answer] }: Words): void {
  const gate = gates.resolve(c.store, id!, answer.join(' '), c.role)
  c.answer(gate, () => print(c, gate))
}

export function list(c: Context, a: { task: string | null; open: boolean }): void {
  const found = gates.load(c.store).filter((gate) => (a.task === null || gate.task === a.task) && (!a.open || gate.answer === null))
  c.answer(found, () => {
    if (found.length === 0) c.say('No gates.')
    for (const gate of found) print(c, gate)
  })
}

export async function wait(c: Context, a: Words & { timeout: number | null }): Promise<void> {
  const gate = await waitFor(c.store.root(), (a.timeout ?? 600) * 1000, () => {
    const found = gates.load(c.store).find((g) => g.id === a.words[0])
    if (!found) throw new Error('no such gate')
    return found.answer === null ? null : found
  })
  if (!gate) throw new Error('timed out; the gate is still open')
  c.answer(gate, () => c.say(gate.answer!))
}

export function decide(c: Context, a: Words & { reason?: string | null }, allow: boolean): void {
  const id = a.words[0]!
  const decision: Decision = { allow, reason: a.reason ?? '', by: c.run ?? c.role }
  write(c.store, id, decision)
  c.answer({ ok: true, id, allow }, () => c.say(`${allow ? 'Approved' : 'Denied'} ${id}. If the user answered first, theirs counts.`))
}
