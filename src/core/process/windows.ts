import fs from 'node:fs'
import path from 'node:path'

/** What a npm or pnpm `.cmd` shim runs, as spelled in it (relative to its folder). */
export type Shim = { kind: 'node'; script: string; node_path: string | null } | { kind: 'direct'; target: string }

const DP0 = String.raw`(?:%~dp0|%dp0%)\\?`
const ECHO_OFF = String.raw`@echo off\n`
const FIND_DP0 = String.raw`GOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n`
const PATHEXT_STRIP = String.raw`SET PATHEXT=%PATHEXT:;\.JS;=;%`
const NODE_PATH_BLOCK = String.raw`(?:@IF NOT DEFINED NODE_PATH \(\n@SET "NODE_PATH=(?<node_path>[^"\r\n]*)"\n\) ELSE \(\n@SET "NODE_PATH=(?<node_path_else>[^"\r\n]*)"\n\)\n)?`
const NODE_EXE = `"${DP0}node\\.exe"`
const named = (group: string): string => `"${DP0}(?<${group}>[^"\\r\\n]+)"`
const pattern = (source: string): RegExp => new RegExp(`^${source}$`, 'i')

/** Modern npm: the interpreter through `%_prog%`. */
const PROG = pattern(
  String.raw`${ECHO_OFF}${FIND_DP0}IF EXIST ${NODE_EXE} \(\nSET "_prog=${DP0}node\.exe"\n\) ELSE \(\nSET "_prog=node"\n${PATHEXT_STRIP}\n\)\nendLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +${named('script')} +%\*`
)
/** Older npm and pnpm: the script in both branches. */
const BRANCHED = pattern(
  String.raw`(?:@SETLOCAL\n)?${NODE_PATH_BLOCK}@?IF EXIST ${NODE_EXE} \(\n${NODE_EXE} +${named('script')} +%\*\n\) ELSE \(\n(?:@?SETLOCAL\n)?@?${PATHEXT_STRIP}\nnode +${named('script_else')} +%\*\n\)`
)
/** Shims of native programs. */
const DIRECT = [pattern(String.raw`${ECHO_OFF}(?:${FIND_DP0})?${named('target')} +%\*`), pattern(String.raw`(?:@SETLOCAL\n)?@?${named('target')} +%\*`)]

/** Recognise exactly the shims npm and pnpm write; anything else stays a batch file. */
export function parseCmdShim(contents: string): Shim | null {
  const text = contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
  // Nothing cmd would read, no drive-relative path or alternate stream.
  const plain = (p: string): boolean => !/[%^&|<>":\r\n]/.test(p) && !/^[\\/]/.test(p)

  const prog = PROG.exec(text)?.groups
  if (prog) return plain(prog.script!) ? { kind: 'node', script: prog.script!, node_path: null } : null

  const both = BRANCHED.exec(text)?.groups
  if (both) {
    if (both.script !== both.script_else || !plain(both.script!)) return null
    const nodePath = both.node_path
    if (nodePath === undefined) return { kind: 'node', script: both.script!, node_path: null }
    // Only an exact prepend, with nothing to expand.
    const prepends = !nodePath.includes('%') && both.node_path_else === `${nodePath};%NODE_PATH%`
    return prepends ? { kind: 'node', script: both.script!, node_path: nodePath } : null
  }
  for (const re of DIRECT) {
    const target = re.exec(text)?.groups?.target
    if (target !== undefined) return plain(target) ? { kind: 'direct', target } : null
  }
  return null
}

/** What a shim runs, when that exists: the program, the script that goes first, and `NODE_PATH` if it sets one. */
export function resolveShim(shim: string, env: NodeJS.ProcessEnv): { exe: string; prefix: string[]; env: Record<string, string> } | null {
  const MAX_BYTES = 64 * 1024
  let parsed: Shim | null = null
  try {
    if (path.isAbsolute(shim) && fs.statSync(shim).size <= MAX_BYTES) parsed = parseCmdShim(fs.readFileSync(shim, 'utf8'))
  } catch {
    return null
  }
  if (!parsed) return null
  const dir = path.dirname(shim)
  if (parsed.kind === 'direct') {
    // A target without an extension, or a batch file, needs cmd's own lookup.
    const target = path.join(dir, parsed.target)
    return /\.(exe|com)$/i.test(target) && isFile(target) ? { exe: target, prefix: [], env: {} } : null
  }
  const script = path.join(dir, parsed.script)
  const node = isFile(script) ? shimNode(dir, env) : null
  if (!node) return null
  if (parsed.node_path === null) return { exe: node, prefix: [script], env: {} }
  const present = envValue(env, 'NODE_PATH')
  return { exe: node, prefix: [script], env: { NODE_PATH: present ? `${parsed.node_path};${present}` : parsed.node_path } }
}

/** The `node` a shim would run: beside it, else the first on PATH in PATHEXT order, if that is an `.exe`. */
function shimNode(dir: string, env: NodeJS.ProcessEnv): string | null {
  const sibling = path.join(dir, 'node.exe')
  if (isFile(sibling)) return sibling
  const extensions = (envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.startsWith('.'))
  for (const entry of (envValue(env, 'PATH') ?? '').split(';')) {
    const folder = entry.trim().replace(/^"|"$/g, '')
    // A relative entry depends on the child's folder.
    if (!folder || !path.isAbsolute(folder)) continue
    const found = extensions.find((ext) => isFile(path.join(folder, `node${ext}`)))
    if (found) return found === '.exe' ? path.join(folder, 'node.exe') : null
  }
  return null
}

/** A variable by its name in any case, as Windows reads them. */
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name]
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : env[key]
}

/** cmd.exe reads this much of a variable. With a longer PATH a batch file finds no program at all. */
const MOST_OF_PATH = 8191
let shortened = { from: '', to: '' }

/** PATH as cmd.exe can read it. Of one that is too long go: what it names twice, then folders that are not there, then the last ones. */
export function pathForCmd(PATH: string, isThere: (dir: string) => boolean = fs.existsSync): string {
  if (PATH.length <= MOST_OF_PATH) return PATH
  if (shortened.from === PATH) return shortened.to
  const seen = new Set([''])
  let dirs = PATH.split(';').filter((dir) => {
    const name = dir.trim().replace(/[\\/]+$/, '').toLowerCase()
    return !seen.has(name) && seen.add(name)
  })
  const isTooLong = (): boolean => dirs.join(';').length > MOST_OF_PATH
  if (isTooLong()) dirs = dirs.filter(isThere)
  while (isTooLong()) dirs.pop()
  shortened = { from: PATH, to: dirs.join(';') }
  return shortened.to
}

const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false

/**
 * Whether cmd.exe, running a batch file, passes `arg` on unchanged. `%VAR%` and `!VAR!` expand even inside quotes and a
 * `"` ends them; without quotes (no space), `& | < > ( )` are commands.
 */
export function batchArgSafe(arg: string): boolean {
  if (/[%!"^\p{Cc}]/u.test(arg)) return false
  return arg === '' || arg.includes(' ') || !/[&|<>()]/.test(arg)
}

/** The first of `args` cmd.exe would not pass on unchanged: a batch file is never started with it. */
export const unsafeBatchArg = (args: readonly string[]): string | null => args.find((a) => !batchArgSafe(a)) ?? null

/** The command line that runs a batch file with its arguments kept literal (Node does not start batch files itself). */
export function batchCommandLine(script: string, args: readonly string[]): string {
  if (script.includes('"') || script.endsWith('\\')) throw new Error('Windows file names may not contain `"` or end with `\\`')
  // /e:ON: the `%` trick below needs cmd's extensions; /v:OFF: `!` stays as it is; /d: no AutoRun commands.
  return `/e:ON /v:OFF /d /c ""${script}"${args.map((a) => ` ${batchArg(a)}`).join('')}"`
}

function batchArg(arg: string): string {
  if (/[\r\n\0]/.test(arg)) throw new Error('batch file arguments are invalid')
  const quote = arg === '' || arg.endsWith('\\') || /[\u0080-\u009f]/.test(arg) || /[^A-Za-z0-9#$*+\-./:?@\\_\u0080-\uffff]/.test(arg)
  const text = arg
    // Backslashes before a quote are doubled, and so is the quote.
    .replace(/(\\*)"/g, '$1$1""')
    // `%cd:~,%` is an empty text: it keeps cmd from reading a variable's name after the `%`.
    .replaceAll('%', '%%cd:~,%')
  return quote ? `"${text.replace(/(\\+)$/, '$1$1')}"` : text
}
