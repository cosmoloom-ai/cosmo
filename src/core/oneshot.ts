import { newId } from './model'
import { AgentKind } from './providers'

/**
 * One-shot jobs (task generation, the intent interview, analysis, commit text, …) for an agent with no headless mode: it answers
 * in a session the user can see. `ask` hands the job to the app (`serve`), which writes the request to a file in the workspace,
 * starts a session that reads it and writes its answer to another file, and settles the job with that answer or with why there is
 * none. Where no app serves jobs, `ask` fails at once.
 */

/** Longest a job may take before the caller gives up. */
const LIMIT_MS = 60 * 60_000

/** A request waiting for its session. The first outcome counts. */
export class Job {
  readonly id = newId('ask')
  private settle: ((outcome: { answer: string } | { error: Error }) => void) | null = null

  constructor(
    readonly kind: AgentKind,
    readonly model: string,
    readonly prompt: string,
    /** The folder the caller worked in. */
    readonly cwd: string
  ) {}

  finish(answer: string): void {
    this.settle?.({ answer })
  }

  fail(why: string): void {
    this.settle?.({ error: new Error(why) })
  }

  /** Whether the caller still waits. */
  open(): boolean {
    return this.settle !== null
  }

  /** Resolves with the answer. */
  wait(): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(`${AgentKind.label(this.kind)} did not answer within an hour`), LIMIT_MS)
      this.settle = (outcome) => {
        this.settle = null
        clearTimeout(timer)
        if ('answer' in outcome) resolve(outcome.answer)
        else reject(outcome.error)
      }
    })
  }
}

let server: ((job: Job) => void) | null = null

/** This process starts sessions for jobs: `start` gets each one as it is asked. */
export function serve(start: (job: Job) => void): void {
  server = start
}

/** Ask `kind` in a session and wait for its answer. */
export async function ask(kind: AgentKind, model: string, prompt: string, cwd: string): Promise<string> {
  if (!server) {
    throw new Error(`${AgentKind.label(kind)} answers only in a Cosmo session; open Cosmo, or choose an agent with a headless mode as the default.`)
  }
  const job = new Job(kind, model, prompt, cwd)
  const answer = job.wait()
  server(job)
  return answer
}

/** The request a session reads, and where its answer goes. */
export const requestText = (prompt: string, answer: string): string => `# A request from Cosmo

Answer the request below. Do not change any file of the project.
Write your whole answer, exactly in the form the request asks for and nothing else, to this file (create it; overwrite it if it is there):

    ${answer}

Then stop.

---

${prompt}
`

/** The session's first message: short, so every agent takes it. */
export const firstMessage = (request: string, answer: string): string =>
  `Read ${request} and do what it asks: write only your answer to ${answer} and change no other file.`
