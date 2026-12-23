import { logWarn } from '../store'
import { sleep } from '../util/async'
import { reason } from '../util/paths'
import { setAppTheme, type Theme } from '../vt'
import { defaultDir, type SessionInfo } from '../ptyd'
import { type Client, connect, Unreachable } from '../ptyd/client'
import { connectOrStart, defaultScript } from '../ptyd/start'
import { LocalWire } from '../wire/local'
import type { Wire } from '../wire/wire'
import { prepare, prepareWire } from './command'
import { allToldOf } from './pty'
import * as registry from './registry'
import { startSize, TermSession } from './session'

/** A core that could not be started is not tried again for so long; sessions run in the app meanwhile. */
const RETRY_AFTER_MS = 60_000
/** Quitting waits so long for the core to end its sessions. */
const QUIT_WITHIN_MS = 1_000
/** Programs that were killed are gone within this. */
const GONE_WITHIN_MS = 1_500

let enabled = false
let script: string | null = null
let dir: string | null = null
let client: Client | null = null
/** The connection being made; one at a time. */
let connecting: Promise<Client | null> | null = null
let retryAt = 0

/**
 * Whether new agents and terminals run in the background core and go on when the app ends. Off: they run in this process. Those in the
 * core stay there either way. `main`: the core's program, when it is not the one next to the app's own.
 */
export function setBackground(on: boolean, main: string | null = null): void {
  enabled = on
  script = main ?? script
  retryAt = 0
}

/** Use the core of folder `at` (tests). */
export function setBackgroundDir(at: string): void {
  dir = at
  client?.close()
  client = null
}

/** The core's client; `start`: the core is started when it does not run and new sessions belong there. */
async function core(start: boolean): Promise<Client | null> {
  if (client?.alive) return client
  if (connecting) {
    const found = await connecting
    if (found || !start) return found
  }
  connecting ??= reach(start && enabled && performance.now() >= retryAt).finally(() => (connecting = null))
  return connecting
}

async function reach(start: boolean): Promise<Client | null> {
  const at = dir ?? defaultDir()
  try {
    client = await (start ? connectOrStart(at, script ?? defaultScript()) : connect(at))
    return client
  } catch (e) {
    if (start) {
      logWarn(`background core: ${reason(e)} (sessions run in the app)`)
      retryAt = performance.now() + RETRY_AFTER_MS
    }
    return null
  }
}

/** Have the core ready before the first session wants it. */
export function warmBackground(): void {
  if (enabled) void core(true)
}

/** The app is connected to the core. */
export const backgroundAttached = (): boolean => client?.alive === true

/**
 * Start a program whose session goes on when the app ends: in the background core, under `key` (the id of a run or a terminal), or in
 * this process when that is off or cannot be had. `meta` notes what it is for `keptSessions`; `history` is what an earlier session
 * showed last (`snapshot`), shown above what the program prints. Rejects when the program cannot be started.
 */
export async function spawnKept(
  key: string,
  meta: Record<string, unknown>,
  program: string,
  args: readonly string[],
  cwd: string,
  env: readonly (readonly [string, string])[],
  cols: number,
  rows: number,
  history: Uint8Array | null
): Promise<TermSession> {
  const command = prepare(program, args, cwd, env)
  const kept = await inCore(program, (client) => client.spawn(key, meta, command, cols, rows, history))
  return kept ? TermSession.kept(kept, key, Date.now()) : TermSession.spawn(program, args, cwd, env, cols, rows, history)
}

/** The same for a program that Cosmo talks with line by line (`Wire`). `passing`: how lines begin that are only pieces. */
export async function spawnWire(
  key: string,
  meta: Record<string, unknown>,
  program: string,
  args: readonly string[],
  cwd: string,
  env: readonly (readonly [string, string])[],
  passing: readonly string[]
): Promise<Wire> {
  const command = prepareWire(program, args, cwd, env)
  return (await inCore<Wire>(program, (client) => client.connectTo(key, meta, command, passing))) ?? LocalWire.start(command, passing)
}

/** What `start` starts in the background core; null when that is off or cannot be had. */
async function inCore<T>(program: string, start: (client: Client) => Promise<T>): Promise<T | null> {
  const background = enabled ? await core(true) : null
  if (!background) return null
  try {
    return await start(background)
  } catch (e) {
    if (!(e instanceof Unreachable)) throw e
    logWarn(`background core: ${e.message} (${program} runs in the app)`)
    return null
  }
}

/** The sessions of the background core, the oldest first; none without a core. */
export async function keptSessions(): Promise<SessionInfo[]> {
  const background = await core(false)
  return background ? background.list().catch(() => []) : []
}

/** Follow a session as `keptSessions` listed it. Its screen comes a moment later; is it gone by then, the session is `lost`. */
export function attachKeptListed(info: SessionInfo): TermSession | null {
  if (!client?.alive) return null
  return TermSession.kept(client.attach(info, ...startSize()), info.key, info.started)
}

/** Follow a wire as `keptSessions` listed it (see `Client.resume`); is it gone by then, it is `lost`. */
export function resumeWire(info: SessionInfo, number: number, unsure: readonly string[]): Wire | null {
  return client?.alive ? client.resume(info, number, unsure) : null
}

/** Follow session `key` of the background core; null when it has none. */
export async function attachKept(key: string): Promise<TermSession | null> {
  const info = (await keptSessions()).find((one) => one.key === key)
  return info ? attachKeptListed(info) : null
}

/** How many programs run in terminals; the limit of running terminals counts them. */
export const liveCount = (): number => registry.all().length
/** Those that go on when the app ends. */
export const keptLiveCount = (): number => registry.all().filter((session) => session.isKept()).length
/** Those that end with the app. */
export const localLiveCount = (): number => liveCount() - keptLiveCount()

/** The app's colours changed: new terminals start in them, and every live one, here and in the core, hears of it now. */
export function setTheme(theme: Theme): void {
  setAppTheme(theme)
  for (const session of registry.all()) session.setTheme(theme)
  client?.setTheme(theme)
}

/**
 * The app quits: the programs that run in this process end, with everything they started. Resolves when they are gone, those of terminals
 * that were closed a moment ago too; false: some are not, and this process must not be taken apart as usual (`allToldOf`).
 */
export async function killAll(): Promise<boolean> {
  await Promise.all(registry.all().map((session) => (session.isKept() ? null : session.kill())))
  return allToldOf(GONE_WITHIN_MS)
}

/** "Quit Completely": every session ends, here and in the background core, and the core too. A core that does not answer is not waited for. */
export async function quitCompletely(): Promise<boolean> {
  const inCore = core(false).then((background) => background?.shutdown())
  const [areGone] = await Promise.all([killAll(), Promise.race([inCore.catch(() => {}), sleep(QUIT_WITHIN_MS)])])
  client?.close()
  client = null
  return areGone
}
