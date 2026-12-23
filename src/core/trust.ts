import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { covers } from './config/workspace_trust'
import { repositoryPlaces } from './git_trust'
import * as home from './home'
import type { Env, TrustPreset } from './providers'
import { createFile, isObject, type JsonObject, jsonText, locate, readObject, swapIn } from './trust/agent_file'
import { grantClaude } from './trust/claude'
import { grantCodex } from './trust/codex'
import { realPath, tooBroad } from './trust/paths'
import { sleep } from './util/async'
import { comparable } from './util/paths'

export { mainRepository } from './git_trust'
export { type Located, locate, swapIn } from './trust/agent_file'
export { claudeTrustKey } from './trust/claude'

/**
 * Agent folder trust, recorded before an agent starts. Most agent CLIs open with a "do you trust this folder?" menu the first time
 * they run somewhere, and would take a message Cosmo types as its answer. So for folders of workspaces the user trusted in Cosmo the
 * agent's own trust record is written up front, in the place and form the agent documents.
 *
 * The agents' files are theirs: one that does not parse or has another shape is left alone, nothing is written when the folder is
 * trusted already, and whenever trust cannot be written the agent asks by itself.
 */
export type Outcome =
  | 'granted'
  /** Trusted already; nothing written. */
  | 'unchanged'
  /** The agent has no settings yet. */
  | 'missing_config'
  /** Someone else is writing the file right now. */
  | 'locked'
  /** The file cannot be read or has an unexpected shape. */
  | 'unreadable'
  /** A root, a home or a folder above a home. */
  | 'too_broad'
  /** The user has not trusted this workspace in Cosmo. */
  | 'not_trusted'

/** The environment the agent will see: the launch's variables on top of Cosmo's own. */
export class TrustEnv {
  private readonly launch: Map<string, string>

  private constructor(launch: Env) {
    this.launch = new Map(launch)
  }

  static forLaunch = (launch: Env): TrustEnv => new TrustEnv(launch)

  /** A variable's value; null when it is unset or blank. */
  get(name: string): string | null {
    const value = this.launch.get(name) ?? process.env[name]
    return value?.trim() ? value : null
  }

  /** The folder `~` stands for in the agent. */
  home(): string {
    return this.launch.get(process.platform === 'win32' ? 'USERPROFILE' : 'HOME')?.trim() || home.dir()
  }

  /** Every folder that might be the user's home. */
  homes(): string[] {
    return [this.get('HOME'), this.get('USERPROFILE'), home.dir()].filter((dir) => dir !== null)
  }
}

/** Agents whose trust covers the folders below, too. */
const COVERS_BELOW = new Set<TrustPreset>(['claude', 'copilot', 'qoder', 'qoder_cn', 'qwen_code', 'kimi'])

/** Record `preset`'s trust for `folder`, the folder the agent starts in. */
export async function grant(preset: TrustPreset, folder: string, env: TrustEnv): Promise<Outcome> {
  if (COVERS_BELOW.has(preset) && tooBroad(folder, env.homes())) return 'too_broad'
  try {
    return await record(preset, folder, env)
  } catch {
    return 'unreadable'
  }
}

async function record(preset: TrustPreset, folder: string, env: TrustEnv): Promise<Outcome> {
  const real = realPath(folder)
  const inHome = (...parts: string[]): string => path.join(env.home(), ...parts)
  switch (preset) {
    case 'claude':
      return grantClaude(folder, env)
    case 'codex':
      return grantCodex(real, env)
    case 'cursor':
      return cursorMarker(inHome('.cursor', 'projects'), real)
    case 'copilot': {
      const custom = env.get('COPILOT_HOME')
      return addToList(path.join(custom && path.isAbsolute(custom) ? custom : inHome('.copilot'), 'config.json'), ['trustedFolders'], real)
    }
    case 'qoder':
      return addToList(inHome('.qoder', 'settings.json'), ['permissions', 'trustDirectories'], real)
    case 'qoder_cn':
      return addToList(inHome('.qoder-cn', 'settings.json'), ['permissions', 'trustDirectories'], real)
    case 'qwen_code':
      return addToList(path.join(qwenDir(env), 'settings.json'), ['permissions', 'trustDirectories'], real)
    case 'antigravity':
      return addToList(inHome('.gemini', 'antigravity-cli', 'settings.json'), ['trustedWorkspaces'], real)
    case 'kimi':
      // Kimi uses its working folder as it is on Windows, resolved elsewhere.
      return kimiMarker(env.get('KIMI_CODE_HOME') ?? inHome('.kimi-code'), process.platform === 'win32' ? path.resolve(folder) : real)
  }
}

/** `grant` for a folder the user trusts in Cosmo, waited for at most `limit` ms; null: no answer in time. */
export async function grantWithin(preset: TrustPreset, folder: string, env: TrustEnv, limit: number): Promise<Outcome | null> {
  if (!covers(folder) && !covers(folder, repositoryPlaces(folder))) return 'not_trusted'
  const answered = new AbortController()
  try {
    return await Promise.race([grant(preset, folder, env), sleep(limit, answered.signal).then(() => null)])
  } finally {
    answered.abort()
  }
}

/** How long an agent's start waits for its trust write, in ms. Codex's file is also written by hook installs, which queue up. */
export const deadline = (preset: TrustPreset): number => (preset === 'codex' ? 20_000 : 1500)

/** A log line about a trust write that began at `started` (`performance.now()`). */
export function describe(preset: TrustPreset, outcome: Outcome | null, started: number): string {
  if (outcome === null) return `workspace trust (${preset}): no answer in time; the agent will ask`
  return `workspace trust (${preset}): ${outcome} in ${Math.round(performance.now() - started)} ms`
}

// ---- lists in JSON settings ----

/** Qwen Code's settings folder; a leading `~` in its variables is the home folder. */
export function qwenDir(env: TrustEnv): string {
  const folder = (name: string): string | null => {
    const value = env.get(name)
    return value?.startsWith('~') ? path.join(env.home(), value.slice(1)) : value
  }
  const cliHome = folder('QWEN_CLI_HOME')
  return folder('QWEN_CONFIG_DIR') ?? (cliHome && path.join(cliHome, '.qwen')) ?? folder('QWEN_HOME') ?? path.join(env.home(), '.qwen')
}

/** Adds `folder` to the list of folders at `keys` in a JSON settings file, made when it is missing. */
function addToList(file: string, keys: string[], folder: string): Outcome {
  const located = locate(file)
  if (located.kind === 'broken') return 'unreadable'
  const present = located.kind === 'at' ? readObject(located.value) : null
  const settings = present?.object ?? {}
  const parents = keys.slice(0, -1).reduce<JsonObject>((at, key) => child(at, key, {}), settings)
  const list = (parents[keys.at(-1)!] ??= [])
  if (!Array.isArray(list)) return 'unreadable'
  const folders = list.filter((entry) => typeof entry === 'string')
  const wanted = comparable(folder)
  if (folders.some((entry) => comparable(entry) === wanted || comparable(realPath(entry)) === wanted)) return 'unchanged'
  parents[keys.at(-1)!] = [...folders, folder]
  if (!present || located.kind !== 'at') {
    createFile(file, jsonText(settings), 0o600)
    return 'granted'
  }
  return swapIn(located.value, Buffer.from(jsonText(settings)), present.raw, 0o600) ? 'granted' : 'locked'
}

function child(at: JsonObject, key: string, missing: JsonObject): JsonObject {
  const next = (at[key] ??= missing)
  if (!isObject(next)) throw new Error(`${key} is not an object`)
  return next
}

// ---- marker files ----

/** `<projects>/<slug>/.workspace-trusted`; the slug keeps letters and digits, with a dash for every other run of characters. */
function cursorMarker(projects: string, folder: string): Outcome {
  const slug = folder.split(/[^A-Za-z0-9]+/).filter(Boolean).join('-')
  const marker = path.join(projects, slug, '.workspace-trusted')
  if (!slug || fs.existsSync(marker)) return 'unchanged'
  createFile(marker, jsonText({ trustedAt: new Date().toISOString(), workspacePath: folder }), 0o644)
  return 'granted'
}

function kimiMarker(kimiHome: string, root: string): Outcome {
  const marker = path.join(kimiHome, 'workspace-trust', kimiTrustKey(root))
  if (fs.existsSync(marker)) return 'unchanged'
  createFile(marker, JSON.stringify({ root, trustedAt: Date.now() }), 0o600)
  return 'granted'
}

/** Kimi's name for a folder: `wd_<slug of its last part>_<12 hex digits of the SHA-256 of its path>`. */
export function kimiTrustKey(root: string): string {
  const slashed = root.replaceAll('\\', '/').replace(/\/+$/, '')
  const normal = /^(\/\/|[A-Za-z]:(\/|$))/.test(slashed) ? slashed.toLowerCase() : slashed
  const last = normal.slice(normal.lastIndexOf('/') + 1).toLowerCase()
  const slug = last.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  const hash = createHash('sha256').update(normal).digest('hex').slice(0, 12)
  return `wd_${/^\.{0,2}$/.test(slug) ? 'workspace' : slug}_${hash}`
}
