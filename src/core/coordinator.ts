import fs from 'node:fs'
import path from 'node:path'
import { slug } from './model'
import { type Store, writeJson } from './store'
import { bool, fields, str } from './util/fields'

/**
 * Coordinators answer their workers' permission prompts (setting "Let coordinators approve worker permission prompts"): a
 * worker's prompt is also sent to the session that started it, which answers with `cosmo approve <id>` or
 * `cosmo deny <id> --reason …`. The user still sees Allow and Deny, and the first answer wins. The coordinator's is a small file,
 * `.cosmo/bus/<run>.coord/<request>`, read and removed by the app.
 */
export interface Decision {
  allow: boolean
  reason: string
  /** The coordinator's run id or role. */
  by: string
}

export const Decision = {
  from(raw: unknown): Decision {
    const f = fields(raw)
    return { allow: bool(f.allow, false), reason: str(f.reason, ''), by: str(f.by, '') }
  }
}

const answersDir = (store: Store, run: string): string => path.join(store.busDir(), `${run}.coord`)
const answerFile = (store: Store, run: string, request: string): string => path.join(answersDir(store, run), slug(request))

/** Delete a run's unread answers: the run is being removed for good. */
export function forgetRun(store: Store, run: string): void {
  fs.rmSync(answersDir(store, run), { recursive: true, force: true })
}

/** The id a coordinator answers with. */
export const promptId = (run: string, request: string): string => `${run}:${request}`

/** Split a prompt id back into its run and request. */
export function parseId(id: string): [run: string, request: string] {
  const [, run, request] = /^([^:/\\]+):(.+)$/s.exec(id) ?? []
  if (!run || !request) throw new Error(`not a prompt id: \`${id}\` (it looks like <run>:<request>)`)
  return [run, request]
}

/** The coordinator's answer (the `cosmo` command writes it). */
export const write = (store: Store, id: string, decision: Decision): void => writeJson(answerFile(store, ...parseId(id)), decision)

/** The coordinator's answer to a prompt, if any; taking it removes it. */
export function take(store: Store, run: string, request: string): Decision | null {
  const file = answerFile(store, run, request)
  try {
    const text = fs.readFileSync(file, 'utf8')
    fs.rmSync(file, { force: true })
    return Decision.from(JSON.parse(text))
  } catch {
    return null
  }
}

/** What the coordinator is told about a worker's prompt. */
export function message(worker: string, tool: string, detail: string, id: string): string {
  const shown = detail.split(/\r?\n/).slice(0, 12).join('\n')
  return (
    `${worker} asks for permission: ${tool}\n${shown}\n\n` +
    `Answer with \`cosmo approve ${id}\` or \`cosmo deny ${id} --reason "why"\`. The user can answer too; the first answer counts.`
  )
}
