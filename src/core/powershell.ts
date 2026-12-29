import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import * as home from './home'
import { spawn } from './process'
import { system32 } from './process/system32'
import { resourceText } from './resources_dir'
import { limiter } from './util/async'

/** Asked for nothing this long, it ends. */
const IDLE_MS = 60_000
/** Compiling C# takes a second or two, more on a busy computer. */
const PRELUDE_MS = 30_000
const PROGRAM = system32('WindowsPowerShell', 'v1.0', 'powershell.exe')
const ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Mta', '-InputFormat', 'Text', '-OutputFormat', 'Text', '-Command', '-']

export class PowerShellError extends Error {
  constructor(
    /** `failed`: the script threw `message`. */
    readonly kind: 'not_started' | 'timed_out' | 'failed',
    message: string
  ) {
    super(message)
    this.name = 'PowerShellError'
  }
}

/**
 * One hidden Windows PowerShell that stays for the next question: starting one takes about half a second, asking it a few
 * milliseconds, and what a script loads (`Add-Type`) stays loaded. Scripts run one after another, each in a scope of its own.
 */
export class PowerShell {
  private child: ChildProcess | null = null
  /** Takes the answer to the script that runs now. */
  private waiting: ((answer: string | PowerShellError) => void) | null = null
  private asked = 0
  private idle: NodeJS.Timeout | undefined
  private readonly queue = limiter(1)

  /** `prelude`: what every PowerShell loads before its first script. */
  constructor(
    private readonly prelude: (() => string) | null = null,
    private readonly program = PROGRAM,
    private readonly args = ARGS
  ) {}

  /** What `script` puts out, a line each. Throws `PowerShellError`; past `limit` milliseconds PowerShell is stopped. */
  run(script: string, limit: number): Promise<string> {
    return this.queue(async () => {
      clearTimeout(this.idle)
      try {
        if (!this.child && this.prelude) await this.load(this.prelude())
        return await this.ask(script, limit)
      } finally {
        this.idle = setTimeout(() => this.stop(), IDLE_MS)
        this.idle.unref()
      }
    })
  }

  /** One without what its scripts need is of no use: the next script gets another. */
  private async load(prelude: string): Promise<void> {
    try {
      await this.ask(prelude, PRELUDE_MS)
    } catch (e) {
      this.stop()
      throw e
    }
  }

  /** End it; the next script starts another. */
  stop(): void {
    this.drop(new PowerShellError('not_started', 'PowerShell was stopped'))
  }

  private drop(why: PowerShellError): void {
    const { child, waiting } = this
    this.child = this.waiting = null
    child?.stdin?.end()
    child?.kill()
    waiting?.(why)
  }

  private ask(script: string, limit: number): Promise<string> {
    const child = (this.child ??= this.start())
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.drop(new PowerShellError('timed_out', `PowerShell did not answer within ${limit / 1000} s`)), limit)
      this.waiting = (answer) => {
        clearTimeout(timer)
        if (typeof answer === 'string') resolve(answer)
        else reject(answer)
      }
      child.stdin!.write(request(++this.asked, script))
    })
  }

  private start(): ChildProcess {
    // Windows deletes no folder that a program runs in.
    const child = spawn(this.program, this.args, { cwd: home.real(), stdio: ['pipe', 'pipe', 'ignore'] })
    const gone = (message: string): void => {
      // One that was replaced says nothing about the script that runs now.
      if (this.child === child) this.drop(new PowerShellError('not_started', message))
    }
    child.on('error', (e) => gone(e.message))
    child.on('exit', () => gone('PowerShell ended'))
    // Writing to one that just ended: `exit` tells it.
    child.stdin!.on('error', () => {})
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const [, id, outcome, text] = /^cosmo:(\d+):(ok|err):(.*)$/.exec(line) ?? []
      if (Number(id) !== this.asked) return
      const said = Buffer.from(text!, 'base64').toString('utf8')
      this.waiting?.(outcome === 'ok' ? said : new PowerShellError('failed', said))
      this.waiting = null
    })
    // Never what keeps Cosmo running.
    child.unref()
    return child
  }
}

/**
 * One line that runs `script` and answers with one line. Both travel in base64: the input's code page is not Unicode, and
 * PowerShell would wrap long lines of output.
 */
function request(id: number, script: string): string {
  const source = Buffer.from(script).toString('base64')
  const utf8 = '[Text.Encoding]::UTF8'
  const line =
    `$cosmo = try { $ErrorActionPreference = 'Stop'; $out = & ([ScriptBlock]::Create(${utf8}.GetString([Convert]::FromBase64String('${source}')))); ` +
    `'ok:' + [Convert]::ToBase64String(${utf8}.GetBytes((@($out) | ForEach-Object { "$_" }) -join "\`n")) } ` +
    `catch { 'err:' + [Convert]::ToBase64String(${utf8}.GetBytes($_.Exception.Message)) }; ` +
    `[Console]::Out.WriteLine("cosmo:${id}:$cosmo"); [Console]::Out.Flush()`
  return `${line}\n`
}

/** `text` as a PowerShell string. */
export const quote = (text: string): string => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`

/**
 * What scripts take their commands from, by name. Left to find them itself, PowerShell looks through every module of the computer, which
 * took 24 seconds on a new one; it remembers them only when nobody stopped it meanwhile.
 */
export const MODULES = 'Import-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility'

/** For the short questions about this computer (its processes, ports). */
export const system = new PowerShell(() => `${MODULES}; Add-Type -TypeDefinition ${quote(resourceText('processes.cs'))}`)
