import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config/dir'
import * as trusted from './config/workspace_trust'
import { socketPath } from './control'
import { cosmoCli } from './doctor'
import * as home from './home'
import { run } from './process'
import type { Env } from './providers/types'
import { logWarn, readJson, updateJson } from './store'
import { limiter, mapLimit } from './util/async'
import { type Fields, fields, list, mapOf, oneOf, str } from './util/fields'
import * as keychain from './util/keychain'
import { reason } from './util/paths'

/**
 * The variables and secrets of a workspace, for its terminals, agents and scripts. The settings are in Cosmo's own folder
 * (`project-env.json`), never in the repository. A secret's value stays where it is (the keychain, 1Password, AWS) and goes straight
 * into the environment of what starts, never into a file.
 */

/** `value`: in this computer's keychain. `one_password`: `op read`. `aws`: AWS Secrets Manager. */
export type Source = 'value' | 'one_password' | 'aws'

export interface Secret {
  /** The variable it is given as. */
  name: string
  source: Source
  /** `op://vault/item/field`, or the id or ARN in AWS. */
  reference: string
  /** AWS: a field of the secret's JSON. */
  json_key: string
  region: string
  profile: string
  /** 1Password: which account. */
  account: string
}

export interface ProjectEnv {
  /** In the order the user added them. */
  vars: Env
  secrets: Secret[]
}

export const Secret = {
  from(raw: unknown): Secret {
    const f = fields(raw)
    const text = (name: string): string => str(f[name], '')
    return {
      ...f,
      name: text('name'),
      source: oneOf(f.source, ['value', 'one_password', 'aws'], 'value'),
      reference: text('reference'),
      json_key: text('json_key'),
      region: text('region'),
      profile: text('profile'),
      account: text('account')
    }
  }
}

export const ProjectEnv = {
  default: (): ProjectEnv => ({ vars: [], secrets: [] }),
  from(raw: unknown): ProjectEnv {
    const f = fields(raw)
    const pair = (entry: unknown): Env[number] => {
      const [name, value] = list(entry, str)
      return [str(name), str(value)]
    }
    return { ...f, vars: list(f.vars, pair), secrets: list(f.secrets, Secret.from) }
  }
}

// ---- the settings ----

const file = (): string => path.join(configDir(), 'project-env.json')

/** Every workspace's settings, by `workspace_trust.key`. */
function projects(raw: unknown): { projects: Record<string, ProjectEnv> } {
  const f = fields(raw)
  return { ...f, projects: Object.fromEntries(mapOf(ProjectEnv.from)(f.projects)) }
}

export const get = (root: string): ProjectEnv => readJson(file(), projects).projects[trusted.key(root)] ?? ProjectEnv.default()

/** Replaces a workspace's variables and secrets; the value of a secret goes in with `setValue`. */
export function set(root: string, env: ProjectEnv): void {
  for (const name of [...env.vars.map(([key]) => key), ...env.secrets.map((secret) => secret.name)]) checkName(name)
  const key = trusted.key(root)
  updateJson(file(), projects, (all) => {
    if (env.vars.length || env.secrets.length) all.projects[key] = env
    else delete all.projects[key]
  })
}

/** Throws unless `name` can name a variable. */
export function checkName(name: string): void {
  if (!isName(name)) throw new Error(`\`${name}\` is not a valid variable name`)
}

const isName = (text: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(text)

const ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(?:[ \t]*(?:"((?:[^"\\]|\\[^])*)"|'([^']*)')|(.*))/gm
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' }

/** The variables of a `.env` text: `KEY=VALUE` lines, maybe after `export`, with `#` comments; a quoted value may span lines. The rest is skipped. */
export function parseDotenv(text: string): Env {
  const found = new Map<string, string>()
  for (const [, name, double, single, plain] of text.matchAll(ASSIGNMENT)) {
    // The last one counts, in its place.
    found.delete(name!)
    found.set(name!, double?.replace(/\\([nrt"\\$])/g, (_, c: string) => ESCAPES[c] ?? c) ?? single ?? plain!.replace(/\s#.*$/, '').trim())
  }
  return [...found]
}

/** Puts `pairs` into the plain variables; a name already there takes the new value. Returns how many are new or changed. */
export function mergeVars(env: ProjectEnv, pairs: Env): number {
  let changed = 0
  for (const [name, value] of pairs) {
    const known = env.vars.find(([key]) => key === name)
    if (known?.[1] === value) continue
    if (known) known[1] = value
    else env.vars.push([name, value])
    changed++
  }
  return changed
}

// ---- secrets ----

/** The keychain entry of a secret's value. */
const slot = (root: string, name: string): string => `env:${createHash('sha256').update(trusted.key(root)).digest('hex').slice(0, 12)}:${name}`

/** Keeps a secret's value in this computer's keychain; an empty one deletes it. */
export async function setValue(root: string, name: string, value: string): Promise<void> {
  checkName(name)
  const entry = slot(root, name)
  if (value) await keychain.set(entry, value)
  else await keychain.delete_(entry)
  for (const key of answers.keys()) if (key.startsWith(`${entry}|`)) answers.delete(key)
}

type Answer = { value: string } | { error: string }

/** What a start waits for a secret. */
const START_LIMIT_MS = 3500
/** What the user waits who pressed Check, and may have to unlock 1Password first. */
const CHECK_LIMIT_MS = 60_000
/** How long an answer, a failure too, is used again: every terminal of a workspace asks. */
const KEEP_MS = 60_000

const answers = new Map<string, { until: number; answer: Promise<Answer> }>()

/** Reads a secret now. Those who ask for the same one meanwhile, and within a minute, get this answer. */
function ask(root: string, secret: Secret, limit: number): Promise<Answer> {
  const entry = {
    until: Infinity,
    answer: lookup(root, secret, limit).then(
      (value) => ({ value }),
      (e: unknown) => ({ error: reason(e) })
    )
  }
  void entry.answer.then(() => (entry.until = Date.now() + KEEP_MS))
  for (const [key, { until }] of answers) if (until < Date.now()) answers.delete(key)
  answers.set(answerKey(root, secret), entry)
  return entry.answer
}

/** All that decides the value, so that an edited secret is read again. */
const answerKey = (root: string, secret: Secret): string => `${slot(root, secret.name)}|${JSON.stringify(secret)}`

function known(root: string, secret: Secret): Promise<Answer> | null {
  const entry = answers.get(answerKey(root, secret))
  return entry && entry.until >= Date.now() ? entry.answer : null
}

/** 1Password asks the user to unlock it: once, not once a secret. */
const oneAtATime = limiter(1)

async function lookup(root: string, secret: Secret, limit: number): Promise<string> {
  const { source, reference, account, region, profile, json_key } = secret
  // No project's folder has a say in what these commands do.
  const read = (program: string, args: string[]): Promise<string> =>
    run(program, args, { cwd: home.dir(), limit }).catch((e: unknown) => Promise.reject(new Error(`${program}: ${reason(e)}`, { cause: e })))
  switch (source) {
    case 'value': {
      const value = await keychain.get(slot(root, secret.name))
      if (value === null) throw new Error('no value stored on this device')
      return value
    }
    case 'one_password':
      if (!reference.startsWith('op://')) throw new Error('a 1Password reference starts with op://')
      return oneAtATime(() => read('op', ['read', '--no-newline', reference, ...(account ? ['--account', account] : [])]))
    case 'aws': {
      if (!reference.trim()) throw new Error('no secret id')
      const where = [...(region ? ['--region', region] : []), ...(profile ? ['--profile', profile] : [])]
      const text = await read('aws', ['secretsmanager', 'get-secret-value', '--secret-id', reference, '--query', 'SecretString', '--output', 'text', ...where])
      return field(text.replace(/[\r\n]+$/, ''), json_key)
    }
  }
}

function field(secret: string, key: string): string {
  if (!key) return secret
  let value: unknown
  try {
    value = JSON.parse(secret)[key]
  } catch {
    throw new Error(`the secret is not JSON, so it has no key \`${key}\``)
  }
  if (value === undefined) throw new Error(`the secret has no key \`${key}\``)
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** What a process of `root`'s workspace gets: the plain variables, then the secrets. One that cannot be read is left out and logged. */
export async function resolve(root: string): Promise<Env> {
  const { vars, secrets } = get(root)
  const values = await mapLimit(secrets, 8, async (secret) => {
    const before = known(root, secret)
    const answer = await (before ?? ask(root, secret, START_LIMIT_MS))
    if ('value' in answer) return [[secret.name, answer.value]] as Env
    if (!before) logWarn(`secret ${secret.name} not resolved: ${answer.error}`)
    return []
  })
  return [...new Map([...vars, ...values.flat()])]
}

/** Reads every secret afresh, for the user to see. `error` is null when it is ready; what starts next gets these answers. */
export function check(root: string): Promise<{ name: string; error: string | null }[]> {
  return mapLimit(get(root).secrets, 8, async (secret) => {
    const answer = await ask(root, secret, CHECK_LIMIT_MS)
    return { name: secret.name, error: 'error' in answer ? answer.error : null }
  })
}

/** What every terminal starts with: the project's variables and secrets, then what scripts in it need to reach this pane and Cosmo. */
export async function terminalEnv(workspace: string | null, paneId: string): Promise<Env> {
  const env: Env = [['COSMO_ENV', '1'], ['COSMO_PANE_ID', paneId]]
  if (workspace !== null) env.unshift(...(await resolve(workspace)), ['COSMO_WORKSPACE', workspace])
  const socket = socketPath()
  if (socket) env.push(['COSMO_SOCKET_PATH', socket])
  const cli = cosmoCli()
  if (cli) env.push(['COSMO_BIN_PATH', cli])
  return env
}

// ---- Conductor ----

/** The commands of a repository's `conductor.json`, offered as the workspace's own setup when it has none. */
export interface ConductorScripts {
  setup: string | null
  archive: string | null
  run: string | null
}

export function conductorScripts(root: string): ConductorScripts | null {
  let scripts: Fields
  try {
    scripts = fields(fields(JSON.parse(fs.readFileSync(path.join(root, 'conductor.json'), 'utf8').replace(/^\uFEFF/, ''))).scripts)
  } catch {
    return null
  }
  const pick = (name: string): string | null => str(scripts[name], '').trim() || null
  const found = { setup: pick('setup'), archive: pick('archive'), run: pick('run') }
  return found.setup || found.archive || found.run ? found : null
}
