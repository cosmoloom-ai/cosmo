import { spawn as nodeSpawn, type ChildProcess, type StdioOptions } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { mayRun, NotTrusted } from './git_trust'
import { timed } from './perf'
import { batchCommandLine, envValue, pathForCmd, resolveShim } from './process/windows'

export { capture, run, runBytes, RunError, type Captured, type RunFailure, type RunOptions } from './process/run'
export { childEnded, ProcessTree } from './process/tree'
export { batchArgSafe, unsafeBatchArg } from './process/windows'

/**
 * Starting other programs (git, gh, agents) the same way on every system: found on PATH, without a console window, leading
 * their own process group, with a clean environment, and never git in a workspace the user has not trusted.
 */
const WINDOWS = process.platform === 'win32'

/** Variables for a child on top of Cosmo's own; `null` takes one away. */
export type Env = Record<string, string | null | undefined> | readonly (readonly [string, string])[]

/** What only this process should see: how Electron or Node started it. An editor opened from a terminal breaks with them. */
const OWN_ENV = new Set(['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ASAR', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', 'CHROME_DESKTOP'])

/** Cosmo's environment with `changes`, for a child. */
export function childEnv(changes: Env = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!OWN_ENV.has(k)) env[k] = v
  for (const [k, v] of Array.isArray(changes) ? (changes as readonly (readonly [string, string])[]) : Object.entries(changes)) {
    // `Path` and `PATH` are one variable on Windows.
    if (WINDOWS) for (const same of Object.keys(env)) if (same !== k && same.toUpperCase() === k.toUpperCase()) delete env[same]
    if (v === null || v === undefined) delete env[k]
    else env[k] = v
  }
  // Also for what is no batch file itself: an agent starts some.
  if (WINDOWS) for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') env[k] = pathForCmd(env[k]!)
  return env
}

const found = new Map<string, { at: number; file: string }>()
const KEEP_FOUND_MS = 30_000
const MOST_FOUND = 500

/** The program's file, looked for on PATH (with PATHEXT on Windows); null when there is none. */
export function which(program: string): string | null {
  if (/[/\\]/.test(program)) return fs.existsSync(program) || (WINDOWS && isWindowsProgram(program)) ? program : null
  const PATH = envValue(process.env, 'PATH') ?? ''
  const key = `${program}\0${PATH}`
  const known = found.get(key)
  if (known && performance.now() - known.at < KEEP_FOUND_MS && isProgram(known.file)) return known.file
  const extensions = WINDOWS ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';') : ['']
  if (WINDOWS && path.extname(program)) extensions.push('')
  for (const dir of PATH.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of extensions) {
      const file = path.join(dir, program + ext)
      if (!isProgram(file)) continue
      if (found.size >= MOST_FOUND) found.clear()
      found.set(key, { at: performance.now(), file })
      return file
    }
  }
  return null
}

function isProgram(file: string): boolean {
  if (WINDOWS) return isWindowsProgram(file)
  const stat = look('statSync', file)
  return !!stat?.isFile() && (stat.mode & 0o111) !== 0
}

/** What comes from the Microsoft Store, as PowerShell 7 often does, is on PATH as a link that can be started but not followed. */
function isWindowsProgram(file: string): boolean {
  const stat = look('statSync', file)
  return stat === null ? !!look('lstatSync', file)?.isSymbolicLink() : !!stat?.isFile()
}

/** Undefined: there is none. Null: the system does not say, as in a folder that lets nobody in; one of those on PATH must not hide the programs of the others. */
function look(how: 'statSync' | 'lstatSync', file: string): fs.Stats | null | undefined {
  try {
    return fs[how](file, { throwIfNoEntry: false })
  } catch {
    return null
  }
}

/** How to start a program. */
export interface Resolved {
  /** The file (the name as given when it is not on PATH). */
  exe: string
  /** Arguments that go before the caller's: the script an npm shim runs. */
  prefix: string[]
  /** What the shim itself would have set. */
  env: Record<string, string>
  /** A batch file: cmd.exe reads its arguments again, so free text must not go in them (`batchArgSafe`). */
  batch: boolean
}

/** Find `program`; a known npm or pnpm shim on Windows becomes what it runs, so arguments arrive as they are. */
export function resolve(program: string, env: Env = {}): Resolved {
  const file = which(program)
  if (!file || !WINDOWS || !/\.(cmd|bat)$/i.test(file)) return { exe: file ?? program, prefix: [], env: {}, batch: false }
  const shim = resolveShim(file, childEnv(env))
  return shim ? { ...shim, batch: false } : { exe: file, prefix: [], env: {}, batch: true }
}

export interface SpawnOptions {
  cwd?: string
  env?: Env
  stdio?: StdioOptions
}

/** Whether the program is git, or runs git where it is started (`gh`, `glab`). */
const startsGit = (program: string): boolean => /^(git|gh|glab)$/i.test(path.parse(program).name)

let gitCount = 0
/** How many git processes were started so far. */
export const gitStarts = (): number => gitCount

/**
 * Start a program that keeps running. Throws `NotTrusted` for git where it may not run. A program that cannot be started
 * says so with the child's `error` event. Hold its `pid` in a `ProcessTree` to stop it with everything it starts.
 */
export function spawn(program: string, args: readonly string[], options: SpawnOptions = {}): ChildProcess {
  const cwd = options.cwd ?? process.cwd()
  if (startsGit(program)) {
    if (!mayRun(cwd)) throw new NotTrusted(cwd)
    gitCount++
  }
  const target = resolve(program, options.env)
  const env = childEnv(options.env)
  Object.assign(env, target.env)
  if (program === 'git') {
    // A read must not take the index lock, or a commit at that moment fails; and nobody reads a prompt in its terminal.
    env.GIT_OPTIONAL_LOCKS = '0'
    env.GIT_TERMINAL_PROMPT = '0'
  }
  // On Unix the child leads a group of its own (one that takes over this terminal must not: it could not read from it); on
  // Windows `detached` would open a console instead.
  const detached = !WINDOWS && options.stdio !== 'inherit'
  const base = { cwd, env, stdio: options.stdio ?? 'pipe', windowsHide: true, detached } as const
  return timed('spawn', `${program} ${args.join(' ')}`, () => {
    // cmd.exe has its own rules for quotes: its command line goes to it as written (`shellCommand`).
    if (!target.batch) return nodeSpawn(target.exe, [...target.prefix, ...args], { ...base, windowsVerbatimArguments: /^cmd(\.exe)?$/i.test(program) })
    return nodeSpawn(envValue(env, 'ComSpec') ?? 'cmd.exe', [batchCommandLine(target.exe, args)], { ...base, windowsVerbatimArguments: true })
  })
}
