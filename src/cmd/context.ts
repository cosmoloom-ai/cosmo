import fs from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { Store, findWorkspace } from '../core/store'

/** Where a command reads and writes; tests give their own. */
export interface Io {
  out(text: string): void
  err(text: string): void
  /** Everything on standard input. */
  stdin(): Promise<string>
  /** Asks on the terminal and reads one line. */
  ask(question: string): Promise<string>
  /** Someone can answer (standard input is a terminal). */
  interactive: boolean
  /** Nobody waits for the answer any more. */
  gone?: AbortSignal
}

export const processIo: Io = {
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  async stdin() {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  },
  async ask(question) {
    const lines = createInterface({ input: process.stdin, output: process.stderr })
    try {
      return await lines.question(question)
    } finally {
      lines.close()
    }
  },
  get interactive() {
    return !!process.stdin.isTTY
  }
}

/** The arguments of a command without flags. */
export interface Words {
  words: string[]
}

/** Who runs the command, in which workspace, and how it answers. */
export class Context {
  readonly root: string
  readonly store: Store
  /** The agent session it runs in. */
  readonly run: string | null

  constructor(
    readonly io: Io,
    /** `--json` was given. */
    readonly json: boolean
  ) {
    this.root = process.env.COSMO_WORKSPACE ?? findWorkspace(process.cwd())
    this.store = new Store(this.root)
    this.run = process.env.COSMO_RUN_ID ?? null
  }

  /** Its workspace exists: there is a `.cosmo` folder. */
  inWorkspace(): boolean {
    return fs.existsSync(this.store.root())
  }

  /** The files of the workspace it runs in. Elsewhere it would make a `.cosmo` folder that no Cosmo reads. */
  workspaceStore(): Store {
    if (!this.inWorkspace()) throw new Error('not in a Cosmo workspace: no .cosmo folder here or above, and COSMO_WORKSPACE is not set')
    return this.store
  }

  say(line = ''): void {
    this.io.out(`${line}\n`)
  }

  /** Text as it is, with a line end after it when it has none. */
  text(text: string): void {
    this.io.out(!text || text.endsWith('\n') ? text : `${text}\n`)
  }

  /** A line for people, on standard error. */
  note(line: string): void {
    this.io.err(`${line}\n`)
  }

  printJson(value: unknown): void {
    this.say(JSON.stringify(value, null, 2))
  }

  /** `value` with `--json`, else what `people` prints. */
  answer(value: unknown, people: () => void): void {
    if (this.json) this.printJson(value)
    else people()
  }

  /** `value` with `--json`, else a line for each of its fields. */
  printFields(value: object): void {
    this.answer(value, () => {
      for (const [name, field] of Object.entries(value)) this.say(`${name}: ${typeof field === 'string' ? field : JSON.stringify(field)}`)
    })
  }

  /** The answer of a command that has nothing to tell. */
  done(): void {
    if (this.json) this.printJson({ ok: true })
  }
}

/** `text` filled up with spaces to `width` characters. */
export const pad = (text: string | number, width: number): string => `${text}${' '.repeat(Math.max(0, width - [...`${text}`].length))}`

/** Whole seconds in an environment variable. */
export function secondsFrom(variable: string, otherwise: number): number {
  const value = process.env[variable]?.trim() ?? ''
  return /^\d+$/.test(value) ? Number(value) : otherwise
}

/** `1 step`, `2 steps`. */
export const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`
