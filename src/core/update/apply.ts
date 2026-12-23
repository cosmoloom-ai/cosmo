import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import * as home from '../home'
import { childEnv } from '../process'
import { logWarn, readJson, writeAtomic, writeJson } from '../store'
import { sleep } from '../util/async'
import { fields, str } from '../util/fields'
import { reason } from '../util/paths'
import { processAlive } from '../util/process_alive'
import { VERSION } from '../version'
import { fs, remove, updateFile } from './files'
import type { Installed } from './install'
import { newer } from './releases'
import { forgetReady, type Ready } from './stage'
import { swap } from './swap'

/*
 * Putting a staged version in place as the app quits, only by renaming: no installer and no shell takes part. The next start
 * compares its own version with the one that was to go in, and says why when it did not.
 *
 * macOS and Linux rename what runs, so the app does it itself. On Windows an app keeps its own files open: there the new
 * version, started as plain Node from its staged copy, waits for this one to end and then takes its place (`replace`).
 */

const applyingFile = (): string => updateFile('applying.json')
const errorFile = (): string => updateFile('apply-error.txt')

const noteFailure = (e: unknown): void => {
  logWarn(`update: ${reason(e)}`)
  writeAtomic(errorFile(), reason(e))
}

/** Put the staged version in place, and open it when asked to. The app ends right after this. */
export async function apply(found: Ready, install: Installed, reopen: boolean): Promise<void> {
  try {
    writeJson(applyingFile(), { version: found.version })
    await remove(errorFile())
    if (process.platform === 'win32') return await startReplacing({ ...found, program: install.program, pid: process.pid, reopen })
    await swap(found.install, found.staged)
    await forgetReady()
  } catch (e) {
    noteFailure(e)
  }
  if (reopen) await open(install.program)
}

/** The version the last run was to put in, when that is still newer than this one, and why it is not here (empty: nobody could say). Told once. */
export async function takeApplied(): Promise<{ version: string; error: string } | null> {
  const version = readJson(applyingFile(), (raw) => str(fields(raw).version, ''))
  const error = fs.existsSync(errorFile()) ? fs.readFileSync(errorFile(), 'utf8').trim() : ''
  await remove(applyingFile())
  await remove(errorFile())
  return newer(version, VERSION) ? { version, error } : null
}

/** Longest wait for the version before to end. */
const END_MS = 60_000
const PREVIOUS = 'COSMO_UPDATE_AFTER'
/** The same as an argument, for a start that takes no variables along (as administrator). */
export const AFTER = '--after='

/** Open the app for a user who asked to restart; it waits for this one to end (`waitForPrevious`). */
export const open = (program: string): Promise<void> =>
  start(program, [], { [PREVIOUS]: String(process.pid) }).catch((e: unknown) => logWarn(`update: could not open ${program}: ${reason(e)}`))

/** The first thing the app does: when it was opened by one that quits, wait for that one, so that they never run side by side. */
export async function waitForPrevious(): Promise<void> {
  const pid = Number(process.env[PREVIOUS] ?? process.argv.find((arg) => arg.startsWith(AFTER))?.slice(AFTER.length))
  delete process.env[PREVIOUS]
  if (pid > 0) await ended(pid)
}

/** Nothing tells when a process that is not a child of this one ends. */
async function ended(pid: number): Promise<boolean> {
  const until = performance.now() + END_MS
  while (processAlive(pid)) {
    if (performance.now() >= until) return false
    await sleep(50)
  }
  return true
}

/** Start a program that outlives this one; throws when it does not start. */
async function start(program: string, args: string[], env: Record<string, string>): Promise<void> {
  // Not in the install's folder, which could then not be renamed. Without `windowsHide`, which would hide the app's own window;
  // it is no console program.
  const child = spawn(program, args, { cwd: home.real(), env: childEnv(env), stdio: 'ignore', detached: true })
  await once(child, 'spawn')
  child.unref()
}

/** What the staged version is told; the version before wrote it, so its fields keep their meaning for ever. */
export interface Replace extends Ready {
  program: string
  pid: number
  reopen: boolean
}

function startReplacing(job: Replace): Promise<void> {
  const program = path.join(job.staged, path.relative(job.install, job.program))
  const script = path.join(job.staged, 'resources', 'app.asar', 'out', 'main', 'replace.js')
  return start(program, [script, JSON.stringify(job)], { ELECTRON_RUN_AS_NODE: '1' })
}

/** How long a command of Cosmo's (an agent's `cosmo wait`) may keep the install in use. */
const IN_USE_MS = 20_000

/** Windows: the staged version takes the place of the one that started it. */
export async function replace({ version, install, staged, program, pid, reopen }: Replace): Promise<void> {
  try {
    if (!(await ended(pid))) throw new Error('Cosmo was still running')
    // This program runs from `staged`, which therefore stays: a copy goes in.
    const copy = `${install}.download`
    await remove(copy)
    await fs.promises.cp(staged, copy, { recursive: true })
    await swap(install, copy, IN_USE_MS)
    await forgetReady()
    await (await import('./installed_apps')).setVersion(install, version)
  } catch (e) {
    noteFailure(e)
  }
  if (reopen) await open(program)
}
