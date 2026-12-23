import fs from 'node:fs'
import path from 'node:path'
import { repositoryPlaces } from '../git_trust'
import { limiter, sleep } from '../util/async'
import type { Outcome, TrustEnv } from '../trust'
import { isObject, type JsonObject, jsonText, locate, readObject, swapIn } from './agent_file'
import { realPath, tooBroad } from './paths'

const FLAG = 'hasTrustDialogAccepted'
/** Waits between tries for Claude's lock. */
const LOCK_PAUSES = [50, 100, 200, 250, 0]

/**
 * Claude's global config: the older `.config.json` in `$CLAUDE_CONFIG_DIR` (or `~/.claude`) when it is there, else `.claude.json`
 * (`.claude-custom-oauth.json` with a custom OAuth address) in `$CLAUDE_CONFIG_DIR` or the home folder.
 */
export function claudeConfigFile(env: TrustEnv): string {
  const custom = env.get('CLAUDE_CONFIG_DIR')
  const older = path.join(custom ?? path.join(env.home(), '.claude'), '.config.json')
  if (fs.existsSync(older)) return older
  return path.join(custom ?? env.home(), env.get('CLAUDE_CODE_CUSTOM_OAUTH_URL') ? '.claude-custom-oauth.json' : '.claude.json')
}

/** How Claude names a folder under `projects`: its absolute path, with `/` on Windows too. */
export function claudeTrustKey(folder: string): string {
  const absolute = path.resolve(folder)
  return process.platform === 'win32' ? absolute.replaceAll('\\', '/') : absolute
}

/**
 * The places Claude checks, each under the keys it may be stored as (as given, and resolved): the folder, then its repository's
 * top folder and a worktree's main repository, because Claude trusts whole repositories.
 */
function places(folder: string, homes: string[]): string[][] {
  const around = repositoryPlaces(realPath(folder)).filter((place) => !tooBroad(place, homes))
  const found: string[][] = []
  for (const place of [folder, ...around]) {
    const keys = [...new Set([claudeTrustKey(place), claudeTrustKey(realPath(place))])]
    if (!found.flat().some((key) => keys.includes(key))) found.push(keys)
  }
  return found
}

/** Marks every place not trusted yet; false when there was nothing to mark. */
function mark(config: JsonObject, wanted: string[][]): boolean {
  config.projects ??= {}
  const { projects } = config
  if (!isObject(projects)) throw new Error('projects is not an object')
  const entry = (key: string): JsonObject => (isObject(projects[key]) ? projects[key] : {})
  const missing = wanted.filter((keys) => !keys.some((key) => entry(key)[FLAG] === true)).flat()
  for (const key of missing) projects[key] = { ...entry(key), [FLAG]: true }
  return missing.length > 0
}

const oneAtATime = limiter(1)

/** Written only under Claude's own lock, a `<config>.lock` folder that is waited for and never broken; the config is never created. */
export function grantClaude(folder: string, env: TrustEnv): Promise<Outcome> {
  const file = claudeConfigFile(env)
  const wanted = places(folder, env.homes())
  return oneAtATime(async () => {
    // Most starts need no write, and then no lock.
    const first = grantNow(file, wanted, false)
    if (first !== 'locked') return first
    const lock = `${file}.lock`
    for (const pause of LOCK_PAUSES) {
      if (takeLock(lock)) {
        try {
          return grantNow(file, wanted, true)
        } finally {
          fs.rmdirSync(lock)
        }
      }
      await sleep(pause)
    }
    return 'locked'
  })
}

function takeLock(lock: string): boolean {
  try {
    fs.mkdirSync(lock)
    return true
  } catch {
    return false
  }
}

/** `locked`: there is something to write, and the lock is not held or someone wrote without it. */
function grantNow(file: string, wanted: string[][], locked: boolean): Outcome {
  const target = locate(file)
  if (target.kind !== 'at') return target.kind === 'absent' ? 'missing_config' : 'unreadable'
  const config = readObject(target.value)
  if (!config) return 'missing_config'
  if (!mark(config.object, wanted)) return 'unchanged'
  return locked && swapIn(target.value, Buffer.from(jsonText(config.object)), config.raw, 0o600) ? 'granted' : 'locked'
}
