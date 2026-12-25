import type { Access } from '../core/mcp/access'
import { required, text, tool, type Tool, ToolError } from '../core/mcp/server/tool'
import { splitArgs } from '../shared/args'
import { publicCommands, shown, Usage } from './command'
import type { Io } from './context'
import { type Gate, run } from './run'
import { SECTIONS } from './table'

// The `cosmo` command as one tool of Cosmo's MCP server. A tool for each command would cost every conversation the descriptions of all.

/** What changes nothing, by the group's name: open to a session that only plans. Everything that is not here is closed to it. */
const LOOKS: Record<string, string> = {
  '': 'ask wait inbox guide ports doctor search usage database help version', terminal: 'list show read wait', agent: 'installed list show read wait get explain manifests', task: 'list read',
  worktree: 'list current', repo: 'list show', machine: 'list status hosts wsl ports', mcp: 'list', config: 'path defaults check', keys: 'path', api: 'snapshot', session: 'snapshot',
  workspace: 'list get cleanup', tab: 'list get', pane: 'list current get layout edges geometry neighbor read wait-output', integration: 'status', layout: 'export', app: 'status ls commands',
  automation: 'list show history', sparse: 'list show', computer: 'permissions capabilities list-apps list-windows get-app-state wait',
  emulator: 'list screenshot', linear: 'list search issue team branch', diagram: 'list show', screen: 'list', contract: 'list'
}

/** What is of no use without a shell: it never ends, takes a secret or a file from its input, or tells about the terminal it runs in. */
const IN_A_SHELL: Record<string, string> = {
  '': 'hook status completion report-agent report-agent-session release-agent', mcp: 'serve run', events: 'subscribe', linear: 'connect'
}

/** An agent gives up on a tool after a minute. */
const LONGEST_MS = 50_000
/** The flags that say how long a command waits, in milliseconds (`1`) or seconds. */
const WAITS: Record<string, Record<string, number>> = {
  wait: { timeout: 1000 }, ask: { timeout: 1000 }, 'terminal wait': { timeoutMs: 1 }, 'agent wait': { timeoutMs: 1, timeout: 1 }, 'agent prompt': { timeout: 1 }, 'agent start': { timeout: 1 },
  'pane wait-output': { timeout: 1 }, 'computer wait': { timeout: 1 }
}
/** By themselves these wait longer than that, or for ever. */
const PATIENT = ['wait', 'ask', 'terminal wait', 'agent wait', 'agent prompt', 'pane wait-output']

/** What a command says that waited in vain. */
const TIME_IS_UP = /timed out|timeout/i

/** The most characters of an answer; the end of a long one matters more than its start. */
const [START, END] = [4_000, 16_000]

const isIn = (list: Record<string, string>, group: string, name: string): boolean => list[group]?.split(' ').includes(name.split(' ')[0]!) ?? false

const NO_CHANGE = 'this session only plans: it may look and change nothing'

/** What the tool runs for a session with this access; `shortened` hears of a command that may not wait as long as it was to. */
const gate = (access: Access, shortened: () => void): Gate => ({ group, command }, args) => {
  const [area, name] = [shown(group.name), shown(command.name)]
  const whole = [area, name].filter(Boolean).join(' ')
  if (area === 'browser') throw new Usage('for the browser there is a tool of its own, `browser`')
  if (command.internal || isIn(IN_A_SHELL, area, name)) throw new Usage(`\`cosmo ${whole}\` is for a shell, not for this tool`)
  if (access === 'plan' && !isIn(LOOKS, area, name)) throw new Error(`\`${whole}\` is not available: ${NO_CHANGE}`)
  const given = args as unknown as Record<string, number | null | string[]>
  const flags = Object.entries(WAITS[whole] ?? {})
  const named = flags.filter(([flag]) => given[flag] !== null)
  // `agent wait --until` has a flag of its own for the time.
  const own = Array.isArray(given.until) && given.until.length > 0 ? flags.at(-1) : flags[0]
  const wanted = named.length > 0 ? named : own && PATIENT.includes(whole) ? [own] : []
  for (const [flag, unit] of wanted) {
    if (((given[flag] as number | null) ?? Infinity) * unit <= LONGEST_MS) continue
    given[flag] = LONGEST_MS / unit
    shortened()
  }
}

/** Every command by its name, in few lines: how one is used is asked for (`help worktree`). */
function overview(access: Access): string {
  const groups = new Map<string, string[]>()
  for (const group of SECTIONS.flatMap((section) => section.groups)) {
    const area = shown(group.name)
    const names = publicCommands(group).map(({ name }) => shown(name)).filter((name) => !isIn(IN_A_SHELL, area, name) && (access === 'full' || isIn(LOOKS, area, name)))
    if (names.length > 0) groups.set(area, [...new Set([...(groups.get(area) ?? []), ...names])])
  }
  const single = groups.get('') ?? []
  for (const elsewhere of ['', 'browser']) groups.delete(elsewhere)
  return [
    '`help <word>` says how these are used, e.g. `help terminal`; `--json` after a command gives JSON.', single.join(', '), ...[...groups].map(([area, names]) => `${area}: ${names.join(', ')}`),
    '--machine <id|label> <command>: the same on a saved machine'
  ].join('\n')
}

function short(answer: string): string {
  const left = answer.length - START - END
  if (left <= 0) return answer
  return `${answer.slice(0, START)}\n… ${left} characters are left out: ask for less (--limit, --lines, one item) …\n${answer.slice(-END)}`
}

export const APP_TOOL: Tool = tool({
  name: 'app',
  description:
    'Everything else Cosmo can do, by its `cosmo` commands: terminals the user sees, other sessions, worktrees, workspaces, automations, ports, SSH machines, phones and emulators, other programs on the screen (computer), Linear, past sessions, usage, notices, showing the user a page. `help` lists them, `help terminal` says how one is used. Not for what you do yourself: files, git, commands that end.',
  params: { command: required(text('as in a shell: terminal read <id> --limit 40')) },
  read_only: false,
  in_plan: true,
  async run({ command }, { access }, signal) {
    const words = splitArgs(command)
    const argv = words[0] === 'cosmo' ? words.slice(1) : words
    if (argv.length === 0 || (argv.length === 1 && argv[0] === 'help')) return overview(access)
    const isElsewhere = argv.slice(0, argv.includes('--') ? argv.indexOf('--') : undefined).some((word) => /^--machine(=|$)/.test(word))
    if (access === 'plan' && isElsewhere) throw new ToolError(`\`--machine\` is not available: ${NO_CHANGE}`)
    if (argv[0] === 'ollama') throw new ToolError('`cosmo ollama` is for a shell, not for this tool')
    const said = { out: '', err: '' }
    let isShorter = false
    const io: Io = { out: (text) => void (said.out += text), err: (text) => void (said.err += text), stdin: async () => '', ask: async () => '', interactive: false, gone: signal }
    const code = await run(argv, io, gate(access, () => void (isShorter = true)))
    const answer = said.out.trim()
    const wrong = said.err.trim().replace(/^cosmo: /, '')
    if (code !== 0 && isShorter && TIME_IS_UP.test(wrong)) return `Not yet, after ${LONGEST_MS / 1000} seconds. Call this again to go on waiting, or do something else meanwhile.`
    if (code !== 0) throw new ToolError([short(answer), wrong].filter(Boolean).join('\n') || `it ended with ${code}`)
    return short(answer) || 'Done.'
  }
})
