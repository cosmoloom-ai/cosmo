import type { ChildProcess } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import type { Socket } from 'node:net'
import path from 'node:path'
import { userAsked } from '../git_trust'
import type { Context } from '../plugin_runtime/context'
import { type Env, ProcessTree, spawn } from '../process'
import { logWarn, writeAtomic } from '../store'
import { limiter } from '../util/async'
import { reason } from '../util/paths'
import { cosmoBinPath, programArgs } from './command'
import { display, type HookCommand } from './manifest'

/** A plugin's command to run: an event hook, a startup command, an action. */
export interface HookRun {
  plugin: string
  plugin_root: string
  cwd: string
  command: HookCommand
  /** An installed plugin's config and state folders. */
  dirs: { config: string; state: string } | null
  log: string
}

/** At most this many plugin commands run at once; the others wait their turn. */
const slots = limiter(16)

/** Then a command is killed, with everything it started: one that hangs would hold its place for good. */
const LIMIT_MS = 60_000

/** Of each output, this much is kept: its end. */
const OUTPUT_KEPT = 256 << 10

export interface Bounded {
  /** The exit code; null when a signal or the time limit ended it. */
  code: number | null
  /** `exit 0`, `killed` or `timed out after 60 s`. */
  status: string
  stdout: string
  stderr: string
}

/** Outputs may stay open after the program ended, held by what it left running: they are not waited for longer. */
const CLOSE_WAIT_MS = 500

/**
 * Run a plugin's command in `cwd` for at most `limitMs`. At the limit it is killed with everything it started; when it ends in time, what
 * it left running (an editor an action opens) lives on. Throws when it cannot be started.
 */
export function runBounded(command: HookCommand, cwd: string, env: Env, limitMs: number): Promise<Bounded> {
  return new Promise((resolve, reject) => {
    // The user installed the plugin, or trusted the workspace it is part of: it may use git.
    const child = userAsked(() => spawn(...programArgs(command, cwd), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }))
    const tree = child.pid === undefined ? null : ProcessTree.contain(child.pid)
    const stdout = keepTail(child.stdout!)
    const stderr = keepTail(child.stderr!)
    let timedOut = false
    const limit = setTimeout(() => {
      timedOut = true
      tree?.kill()
    }, limitMs)
    child.on('error', (e) => {
      clearTimeout(limit)
      reject(e)
    })
    child.on('exit', () => {
      clearTimeout(limit)
      tree?.release()
      const closing = setTimeout(done, CLOSE_WAIT_MS)
      child.on('close', () => {
        clearTimeout(closing)
        done()
      })
    })
    const done = () => resolve({ code: timedOut ? null : child.exitCode, status: statusOf(child, timedOut, limitMs), stdout: stdout(), stderr: stderr() })
  })
}

function statusOf(child: ChildProcess, timedOut: boolean, limitMs: number): string {
  if (timedOut) return `timed out after ${limitMs / 1000} s`
  return child.exitCode === null ? 'killed' : `exit ${child.exitCode}`
}

/** Keeps the end of an output. It is read on after the program ended, so that what it left running can still write. */
function keepTail(stream: NodeJS.ReadableStream): () => string {
  let chunks: Buffer[] = []
  let size = 0
  stream.on('data', (chunk: Buffer) => {
    chunks.push(chunk)
    size += chunk.length
    while (size - chunks[0]!.length >= OUTPUT_KEPT) size -= chunks.shift()!.length
  })
  return () => {
    const all = Buffer.concat(chunks)
    chunks = []
    size = 0
    stream.removeAllListeners('data').resume()
    // It does not keep this process alive.
    ;(stream as Socket).unref?.()
    return all.subarray(Math.max(0, all.length - OUTPUT_KEPT)).toString('utf8')
  }
}

const unixSecs = (): number => Math.floor(Date.now() / 1000)

/** The start of a log line: when, what for, whose and which command. */
export const logHead = (label: string, plugin: string, command: HookCommand): string => `${unixSecs()} [${label}] ${plugin}: ${display(command)}`

/** What a command did, for the log: `exit 0: <stdout> | stderr: <stderr>`. */
export function outcome({ status, stdout, stderr }: Bounded): string {
  const errors = capped(stderr)
  return `${status}: ${capped(stdout)}${errors && ` | stderr: ${errors}`}`
}

const LOGGED_CHARS = 2000

function capped(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= LOGGED_CHARS) return trimmed
  return `${trimmed.slice(0, LOGGED_CHARS).replace(/[\ud800-\udbff]$/, '')}…`
}

/** Run a plugin's command and log it. Returns the log line: `<unix secs> [<label>] <plugin>: <command> → <result>`. */
export async function runLogged(run: HookRun, label: string, env: Env): Promise<string> {
  const result = await slots(async () => outcome(await runBounded(run.command, run.cwd, env, LIMIT_MS))).catch((e: unknown) => `error: ${reason(e)}`)
  const line = `${logHead(label, run.plugin, run.command)} → ${result}\n`
  appendLog(run.log, line)
  return line
}

/**
 * What every command of a plugin finds in its environment. Its config and state folders are made when missing; what the context does not
 * have is left out.
 */
export function pluginEnv(run: HookRun, context: Context): Record<string, string> {
  if (run.dirs) for (const dir of [run.dirs.config, run.dirs.state]) mkdirSync(dir, { recursive: true })
  const env = {
    COSMO_ENV: '1',
    COSMO_BIN_PATH: cosmoBinPath(),
    COSMO_PLUGIN_ID: run.plugin,
    COSMO_PLUGIN_ROOT: run.plugin_root,
    COSMO_PLUGIN_CONTEXT_JSON: JSON.stringify(context),
    COSMO_PLUGIN_CONFIG_DIR: run.dirs?.config,
    COSMO_PLUGIN_STATE_DIR: run.dirs?.state,
    COSMO_WORKSPACE: context.workspace?.path,
    COSMO_WORKSPACE_ID: context.workspace?.path,
    COSMO_PANE_ID: context.terminal?.id,
    COSMO_PLUGIN_CLICKED_URL: context.link?.url,
    COSMO_PLUGIN_LINK_HANDLER_ID: context.link?.handler,
  }
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined))
}

const LOG_LIMIT = 512 << 10
const LOG_KEPT = 256 << 10

/** Append to a plugin's log; a log that has grown large is first cut to its end, from a line's start. */
export function appendLog(log: string, line: string): void {
  try {
    mkdirSync(path.dirname(log), { recursive: true })
    if ((statSync(log, { throwIfNoEntry: false })?.size ?? 0) > LOG_LIMIT) {
      const tail = readFileSync(log).subarray(-LOG_KEPT)
      writeAtomic(log, tail.subarray(tail.indexOf('\n') + 1))
    }
    appendFileSync(log, line)
  } catch (e) {
    logWarn(`could not write ${log}: ${reason(e)}`)
  }
}
