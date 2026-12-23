import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { find, Help, parse, Usage, usageOf, type Found } from './command'
import { Context, processIo, type Io } from './context'
import { Exit } from './exit'
import { SECTIONS } from './table'

/** Runs one `cosmo` command; the answer is its exit code: 0 ok, 1 failed, 2 the command line is wrong. */
export async function run(argv: string[], io: Io = processIo): Promise<number> {
  if (argv[0] === 'ollama') return failing(io, false, async () => (await import('../core/session/ollama')).run(argv.slice(1)))

  // What follows `--` is not ours: `cosmo mcp add x -- npx tool --json`.
  const dashes = argv.indexOf('--')
  const [own, rest] = dashes < 0 ? [argv, []] : [argv.slice(0, dashes), argv.slice(dashes)]
  if (own.some((arg) => arg === '--machine' || arg.startsWith('--machine='))) {
    return failing(io, own.includes('--json'), async () => (await import('./machine_route')).route(own, rest))
  }
  const json = own.includes('--json')
  const words = [...own.filter((arg) => arg !== '--json'), ...rest]

  return failing(io, json, async () => {
    if (words.length === 0) return io.out(`${(await import('./help')).overview()}\n`)
    const found = find(SECTIONS, words)
    try {
      await found.command.run(new Context(io, json), parse(found))
    } catch (e) {
      throw e instanceof Usage && !e.message ? new Usage(usage(found)) : e
    }
  })
}

const usage = ({ group, command }: Found): string => `usage: ${usageOf(group, command)}`

/** The exit code of `work`; what went wrong is said on standard error. */
async function failing(io: Io, json: boolean, work: () => Promise<void>): Promise<number> {
  try {
    await work()
    return 0
  } catch (e) {
    if (e instanceof Help) {
      const { helpText } = await import('./help')
      io.out(helpText(e))
      return 0
    }
    if (e instanceof Exit) {
      if (e.message) io.err(`${e.message}\n`)
      return e.code
    }
    const wrongLine = e instanceof Usage
    const message = reasons(e)
    io.err(json ? `${JSON.stringify({ error: { code: wrongLine ? 'usage' : 'failed', message } })}\n` : `cosmo: ${message}\n`)
    return wrongLine ? 2 : 1
  }
}

/** An error's message with those of its causes. */
function reasons(e: unknown): string {
  const messages: string[] = []
  for (let at = e; at instanceof Error; at = at.cause) if (!messages.some((m) => m.includes((at as Error).message))) messages.push(at.message)
  return messages.length ? messages.join(': ') : String(e)
}

/** This file is the program, not imported by a test. */
function isProgram(): boolean {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isProgram()) {
  // The reader left (`cosmo … | head -1`): nobody wants the rest.
  process.stdout.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? 0 : 1))
  const code = await run(process.argv.slice(2))
  // Leave as soon as everything is written, whatever still holds the event loop.
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((done) => stream.write('', done))))
  process.exit(code)
}
