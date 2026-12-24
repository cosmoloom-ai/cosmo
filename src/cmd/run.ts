import { type Args, find, type Flags, type Found, Help, parse, Usage, usageOf } from './command'
import { Context, processIo, type Io } from './context'
import { Exit } from './exit'
import { SECTIONS } from './table'

/** Looks at a command before it runs: throws when it is not to, and may change what it was given. */
export type Gate = (found: Found, args: Args<Flags>) => void

/** Runs one `cosmo` command; the answer is its exit code: 0 ok, 1 failed, 2 the command line is wrong. */
export async function run(argv: string[], io: Io = processIo, gate?: Gate): Promise<number> {
  if (argv[0] === 'ollama') return failing(io, false, async () => (await import('../core/session/ollama')).run(argv.slice(1)))

  // What follows `--` is not ours: `cosmo mcp add x -- npx tool --json`.
  const dashes = argv.indexOf('--')
  const [own, rest] = dashes < 0 ? [argv, []] : [argv.slice(0, dashes), argv.slice(dashes)]
  if (own.some((arg) => arg === '--machine' || arg.startsWith('--machine='))) {
    return failing(io, own.includes('--json'), async () => (await import('./machine_route')).route(io, own, rest))
  }
  const json = own.includes('--json')
  const words = [...own.filter((arg) => arg !== '--json'), ...rest]

  return failing(io, json, async () => {
    if (words.length === 0) return io.out(`${(await import('./help')).overview()}\n`)
    const found = find(SECTIONS, words)
    try {
      const args = parse(found)
      gate?.(found, args)
      await found.command.run(new Context(io, json), args)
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
