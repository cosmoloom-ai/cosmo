import fs from 'node:fs'
import { childEnv, resolve, type Resolved, unsafeBatchArg } from '../process'
import { batchCommandLine, envValue } from '../process/windows'
import * as termSettings from '../term_settings'
import { VERSION } from '../version'
import { appTheme, Theme } from '../vt'

/** A program ready to start in a terminal or on pipes, here or in the background core. */
export interface Command {
  /** As the user named it. */
  program: string
  file: string
  args: string[]
  cwd: string
  /** Its whole environment. */
  env: Record<string, string>
  /** On Windows its arguments are one command line already. */
  verbatim?: boolean
}

/** Variables of the terminal Cosmo was started from, and of multiplexers around it: programs would talk to that one instead. */
const OUTER_TERMINAL = [
  'ITERM_SESSION_ID', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'WEZTERM_PANE', 'KITTY_WINDOW_ID', 'WT_SESSION',
  'TMUX', 'TMUX_PANE', 'STY', 'ZELLIJ', 'ZELLIJ_SESSION_NAME', 'ZELLIJ_PANE_ID'
]
/** Agents mark the shells they run: Cosmo started from one must not make every terminal look like that agent's child. */
const OUTER_AGENT = [
  'CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CODEX_THREAD_ID', 'OMPCODE'
]

/** Cosmo's own environment without the traces of what Cosmo was started from. */
const outer = (): Record<string, null> => Object.fromEntries([...OUTER_TERMINAL, ...OUTER_AGENT].map((name) => [name, null]))

/** The environment of a terminal's program: Cosmo's own, what the terminal is and can do, then `changes`. */
function paneEnv(changes: Record<string, string>): Record<string, string> {
  const windows = process.platform === 'win32'
  const fallbacks = {
    // fish redraws its prompt after a resize; the text reflows here, so both together would leave copies of it.
    fish_handle_reflow: '0',
    // Claude Code shows pictures only in terminals it knows.
    CLAUDE_CODE_FORCE_TERMINAL_IMAGES: termSettings.get().inline_images ? '1' : '0'
  }
  const env = childEnv({
    ...outer(),
    ...Object.fromEntries(Object.entries(fallbacks).filter(([name]) => process.env[name] === undefined)),
    TERM_PROGRAM: 'cosmo',
    TERM_PROGRAM_VERSION: VERSION,
    FORCE_HYPERLINK: '1',
    // For programs that choose their colours without asking the terminal.
    COLORFGBG: Theme.colorfgbg(appTheme()),
    ...(windows ? {} : { TERM: 'xterm-256color', COLORTERM: 'truecolor' }),
    ...changes
  })
  return env as Record<string, string>
}

/** The environment of a program on pipes: no terminal, but one that programs it starts find reasonable. */
function pipeEnv(changes: Record<string, string>): Record<string, string> {
  const none = Object.fromEntries(['TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'COLORTERM', 'COLORFGBG', 'FORCE_COLOR'].map((name) => [name, null]))
  return childEnv({ ...outer(), ...none, ...(process.platform === 'win32' ? {} : { TERM: 'xterm-256color' }), ...changes }) as Record<string, string>
}

type Vars = readonly (readonly [string, string])[]

/** Find `program` and work out how to start it in a terminal. Throws the reason when it cannot be started. */
export function prepare(program: string, args: readonly string[], cwd: string, env: Vars): Command {
  const target = found(program, args, cwd, env)
  // cmd.exe has its own rules for quotes: its command line goes to it as written (`shellCommand`).
  return { program, file: target.exe, args: [...target.prefix, ...args], cwd, env: paneEnv({ ...Object.fromEntries(env), ...target.env }), verbatim: /^cmd(\.exe)?$/i.test(program) }
}

/** The same for a program that is to run on pipes. */
export function prepareWire(program: string, args: readonly string[], cwd: string, env: Vars): Command {
  const target = found(program, args, cwd, env)
  const vars = pipeEnv({ ...Object.fromEntries(env), ...target.env })
  if (!target.batch) return { program, file: target.exe, args: [...target.prefix, ...args], cwd, env: vars }
  return { program, file: envValue(vars, 'ComSpec') ?? 'cmd.exe', args: [batchCommandLine(target.exe, args)], cwd, env: vars, verbatim: true }
}

function found(program: string, args: readonly string[], cwd: string, env: Vars): Resolved {
  const target = resolve(program, env)
  const unsafe = target.batch ? unsafeBatchArg(args) : null
  if (unsafe !== null) throw new Error(`cmd.exe would read ${program}'s argument ${JSON.stringify(unsafe)} as commands or variables`)
  if (!canRun(target.exe)) throw new Error(`there is no program ${program}`)
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the folder ${cwd} does not exist`)
  return target
}

function canRun(file: string): boolean {
  try {
    fs.accessSync(file, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}
