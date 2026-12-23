/** Which agent a process is, by its name and its command line. */

export interface Command {
  /** The program's file name (`claude.exe`, `node`). */
  name: string
  /** Its command line, when read. */
  argv: readonly string[] | null
}

/** The agents (named as the screen rules name them) and the commands that start them. */
const COMMANDS: Record<string, readonly string[]> = {
  agy: ['agy', 'antigravity', 'antigravity-cli'],
  amp: ['amp', 'amp-local'],
  claude: ['claude', 'claude-code'],
  cline: ['cline', '.cline'],
  codex: ['codex'],
  copilot: ['copilot', 'github-copilot', 'ghcs'],
  cursor: ['cursor-agent', 'cursor'],
  devin: ['devin', 'devin-cli', 'devin cli'],
  droid: ['droid'],
  gemini: ['gemini'],
  grok: ['grok', 'grok-build'],
  hermes: ['hermes', 'hermes-agent'],
  kilo: ['kilo', 'kilo-code', 'kilo code'],
  kimi: ['kimi', 'kimi-code', 'kimi code'],
  kiro: ['kiro-cli', 'kiro'],
  letta: ['letta', 'letta-code', 'letta code'],
  maki: ['maki'],
  mastracode: ['mastracode', 'mastra-code', 'mastra code'],
  muse: ['muse', 'muse-code', 'muse-cli'],
  omp: ['omp'],
  opencode: ['opencode', 'opencode2', 'open-code'],
  pi: ['pi'],
  qodercli: ['qodercli', 'qoderclicn', 'qoder', 'qodercn'],
  qwen: ['qwen', 'qwen-code', 'qwen code']
}
const AGENTS = new Map(Object.entries(COMMANDS).flatMap(([agent, names]) => names.map((name) => [name, agent])))

/** npm packages whose entry script (without its extension) is the agent. */
const PACKAGES: Record<string, string> = {
  '@earendil-works/pi-coding-agent/dist/cli': 'pi',
  '@earendil-works/pi-coding-agent/dist/bundle/cli': 'pi',
  '@oh-my-pi/pi-coding-agent/dist/cli': 'omp',
  '@moonshot-ai/kimi-code/dist/main': 'kimi',
  '@qwen-code/qwen-code/dist/index': 'qwen',
  'mastracode/dist/cli': 'mastracode',
  '@letta-ai/letta-code/letta': 'letta'
}

const fileName = (path: string): string => path.split(/[/\\]/).findLast(Boolean) ?? path

/** A command's name to compare: lower case, without a launcher's extension. */
export const stem = (path: string): string => fileName(path).trim().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|js|mjs|cjs)$/, '')

/** The agent a command or process name stands for (`claude.exe`, `/usr/bin/codex`). */
export function lookup(name: string): string | null {
  const wanted = stem(name)
  // Muse's programs carry their version.
  return AGENTS.get(wanted) ?? (/^muse-bin-\d/.test(wanted) ? 'muse' : null)
}

/** The agent at a path: by its file name, or as the entry script of a package. */
function agentAt(path: string): string | null {
  const plain = path.replace(/^["']+|["']+$/g, '')
  if (!plain || plain.startsWith('-')) return null
  const entry = plain.toLowerCase().split(/[/\\]+/).join('/').split('node_modules/').at(-1)!.replace(/\.[cm]?js$/, '')
  return lookup(plain) ?? (plain.includes('node_modules') ? (PACKAGES[entry] ?? null) : null)
}

/** Programs that run something else: the agent is what they run. Null: it cannot be told. */
type Runner = (args: readonly string[]) => string | null

/** How a program that runs a script reads its options. */
interface Options {
  /** They bring the program itself, or name a module: no script. `-c` also matches `-cprint(1)`, `--eval` also `--eval=…`. */
  inline: RegExp
  /** They take the next argument. */
  valued: RegExp
}

const script =
  ({ inline, valued }: Options): Runner =>
  (args) => {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!
      if (arg === '--') return agentAt(args[i + 1] ?? '')
      if (inline.test(arg)) return null
      if (!arg.startsWith('-')) return agentAt(arg)
      if (valued.test(arg)) i++
    }
    return null
  }

/** The first word of a command typed for cmd.exe or PowerShell, past `&`, `.` and `call`. */
function commandLineAgent(text: string): string | null {
  for (const [, double, single, plain] of text.matchAll(/"([^"]*)"?|'([^']*)'?|(\S+)/g)) {
    const word = (double ?? single ?? plain!).trim()
    if (!/^(?:&|\.|call)$/i.test(word)) return agentAt(word)
  }
  return null
}

const cmd: Runner = (args) => {
  const at = args.findIndex((arg) => /^"?\/[ck]"?$/i.test(arg))
  return at < 0 ? null : commandLineAgent(args.slice(at + 1).join(' ').replace(/^"(?=")/, ''))
}

const POWERSHELL_VALUED =
  /^-(?:configurationname|executionpolicy|ep|ex|inputformat|outputformat|psconsolefile|version|windowstyle|workingdirectory|wd)$/

const powershell: Runner = (args) => {
  for (let i = 0; i < args.length; i++) {
    // Windows PowerShell also takes `/File`; `/usr/bin/x` is a path.
    const flag = args[i]!.replaceAll('"', '').toLowerCase().replace(/^\/(?=[^/\\]*$)/, '-')
    if (/^-(?:file|f)$/.test(flag)) return agentAt(args[i + 1] ?? '')
    if (/^-(?:command|c)$/.test(flag)) return commandLineAgent(args.slice(i + 1).join(' '))
    if (/^-(?:encodedcommand|enc|e)$/.test(flag)) return null
    if (!flag.startsWith('-')) return agentAt(args[i]!)
    if (POWERSHELL_VALUED.test(flag)) i++
  }
  return null
}

const posixShell = script({ inline: /^-[^-]*c/, valued: /^-[oO]$/ })
const RUNNERS: [RegExp, Runner][] = [
  [/^(?:node|bun)$/, script({ inline: /^(?:-[ep]|--(?:eval|print)(?:=|$))/, valued: /^(?:-r|--require|--import|--loader|--experimental-loader|--inspect-port)$/ })],
  [/^python(?:\d+(?:\.\d+)*)?$/, script({ inline: /^-[cm]/, valued: /^-[WX]$/ })],
  [/^-?(?:sh|bash|zsh|fish)$/, posixShell],
  [/^cmd$/, cmd],
  [/^(?:powershell|pwsh)$/, powershell],
  // What runs inside belongs to its server.
  [/^tmux$/, () => null]
]

const runnerOf = (name: string): Runner | null => RUNNERS.find(([names]) => names.test(stem(name)))?.[1] ?? null

/** Whether `name` is a program that runs something else, so that only its command line tells what it is. */
export const isRunner = (name: string): boolean => runnerOf(name) !== null

/** The agent a process is: what it runs when it runs something else, else what it was started as, or its own name. */
export function identify({ name, argv }: Command): string | null {
  const startedAs = argv?.[0] || name
  const runner = runnerOf(startedAs) ?? runnerOf(name)
  if (runner) return argv && runner(argv.slice(1))
  return lookup(startedAs) ?? lookup(name) ?? agentAt(startedAs)
}

/** A command line's words: quotes hold a word together. */
export const words = (line: string): string[] => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain!)
