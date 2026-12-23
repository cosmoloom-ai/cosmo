import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Provider } from '../accounts'
import * as userHome from '../home'
import { logWarn, replaceFile } from '../store'
import { setString } from '../toml_edit'
import { limiter } from '../util/async'
import { canonical, reason, samePath } from '../util/paths'

/**
 * The home folders of saved accounts. Each keeps its own login and settings that belong to it, and links to the default folder for
 * what all accounts share: conversations and prompt history (so a conversation goes on under another account), commands, skills,
 * plugins. A file that may hold a login is never copied or linked.
 */

const WINDOWS = process.platform === 'win32'
const MAC = process.platform === 'darwin'

/** What an account shares, by name. `made`: created empty when the default folder has none yet, so that every account writes to one. */
interface Shared {
  folders: { made: string[]; ifThere: string[] }
  files: { made: string[]; ifThere: string[] }
}

const CLAUDE: Shared = {
  folders: { made: ['projects', 'file-history', 'todos', 'plans'], ifThere: [] },
  files: { made: ['history.jsonl'], ifThere: [] }
}

const CODEX: Shared = {
  folders: { made: ['sessions', 'archived_sessions'], ifThere: ['prompts', 'rules', 'skills'] },
  files: { made: ['history.jsonl'], ifThere: ['AGENTS.md'] }
}

/** Of `~/.gemini/antigravity-cli`. The rest (daemon, presence, caches, logs, the login) stays with the account. */
const ANTIGRAVITY: Shared = {
  folders: {
    made: ['brain', 'conversations'],
    ifThere: ['annotations', 'implicit', 'skills', 'mcp', 'builtin', 'bin', 'plugin_data', 'plugin_cli_shims']
  },
  files: { made: ['history.jsonl'], ifThere: ['settings.json'] }
}

/** Folders of the default Claude folder that belong to one login or one running Claude; every other folder is shared. */
const CLAUDE_OWN = new Set([
  'sessions', 'statsig', 'shell-snapshots', 'ide', 'logs', 'debug', 'cache', 'backups', 'downloads', 'image-cache', 'paste-cache', 'session-env',
  'state', 'telemetry', 'teams', 'tasks', 'usage-data', 'local', 'remote', 'jobs', 'traces', 'uploads', 'scratch', 'daemon', 'chrome', 'bridge-spawn',
  'api-dumps', 'ccr', 'feedback', 'feedback-bundles', 'file-transfers', 'local-settings', 'mcp-discovery-cache', 'mcp-skill-archives',
  'project-settings', 'remote-control', 'seed-admin', 'shares', 'startup-perf', 'storage-v2', 'systemd', 'dump-prompts'
])

const oneAtATime = limiter(1)

/** Makes the account folder `home`, or brings it up to date with the default folder `system`. What cannot be shared is logged and stays apart. */
export function prepare(provider: Provider, home: string, system: string): Promise<void> {
  return oneAtATime(async () => {
    await fsp.mkdir(home, { recursive: true, mode: 0o700 })
    switch (provider) {
      case 'claude':
        return prepareClaude(home, system)
      case 'codex':
        await share(CODEX, system, home)
        return mirrorCodexConfig(system, home)
      case 'antigravity':
        return prepareAntigravity(home, system)
    }
  })
}

async function prepareClaude(home: string, system: string): Promise<void> {
  await share(CLAUDE, system, home)
  const own = (name: string): boolean => CLAUDE_OWN.has(name) || /^(\.|daemon|agent-memory)/.test(name)
  for (const name of await names(system)) {
    if (!own(name) && (await isFolder(path.join(system, name)))) await linkMissing(path.join(system, name), path.join(home, name))
  }
  // The default memory is imported, not copied, so that edits there reach every account.
  const memory = path.join(system, 'CLAUDE.md')
  if (!(await exists(memory))) return
  const usual = samePath(canonical(system), canonical(path.join(userHome.dir(), '.claude')))
  const line = `@${usual ? '~/.claude/CLAUDE.md' : memory.replaceAll('\\', '/')}\n`
  await fsp.writeFile(path.join(home, 'CLAUDE.md'), line, { flag: 'wx' }).catch(unlessThere)
}

/**
 * A home folder for agy: every entry of the user's home linked in, but `.gemini`, which is rebuilt with its shared parts linked, and
 * on macOS `Library/Keychains`. With no keychain to reach, agy keeps the login in a file of this home instead of under the one
 * name all accounts would share.
 */
async function prepareAntigravity(home: string, user: string): Promise<void> {
  await linkEntries(user, home, MAC ? ['.gemini', 'Library'] : ['.gemini'])
  if (MAC) await linkEntries(path.join(user, 'Library'), path.join(home, 'Library'), ['Keychains'])
  const gemini = path.join(home, '.gemini')
  await linkEntries(path.join(user, '.gemini'), gemini, ['antigravity-cli'])
  const own = path.join(gemini, 'antigravity-cli')
  await fsp.mkdir(own, { recursive: true })
  await share(ANTIGRAVITY, path.join(user, '.gemini', 'antigravity-cli'), own)
}

async function linkEntries(from: string, to: string, except: string[]): Promise<void> {
  await fsp.mkdir(to, { recursive: true })
  for (const name of await names(from)) if (!except.includes(name)) await linkMissing(path.join(from, name), path.join(to, name))
}

// ---- sharing ----

async function share({ folders, files }: Shared, system: string, home: string): Promise<void> {
  const each = async (list: string[], act: (source: string, target: string) => Promise<void>): Promise<void> => {
    for (const name of list) await act(path.join(system, name), path.join(home, name)).catch((e) => logWarn(`account home: ${name} not shared: ${reason(e)}`))
  }
  await each(folders.made, shareFolder)
  await each(folders.ifThere, async (source, target) => ((await isFolder(source)) ? shareFolder(source, target) : undefined))
  // A link to a file needs a privilege on Windows.
  if (WINDOWS) return
  await each(files.made, async (source, target) => {
    await fsp.mkdir(system, { recursive: true })
    await fsp.writeFile(source, '', { flag: 'a' })
    await shareHistory(source, target)
  })
  await each(files.ifThere, async (source, target) => ((await exists(source)) ? linkMissing(source, target) : undefined))
}

/** `target` becomes a link to the folder `source`; what the account kept there by itself moves into `source` first. */
async function shareFolder(source: string, target: string): Promise<void> {
  if (await isLink(target)) return
  await fsp.mkdir(source, { recursive: true })
  if (await exists(target)) {
    if (!(await isFolder(target))) throw new Error('a file is in the way')
    if (!(await moveInto(target, source))) throw new Error("some of its files have the same names as the default folder's")
  }
  await link(source, target)
}

/** Moves what `from` holds into `to`; a file whose name is taken stays. Returns whether `from` is empty, and gone. */
async function moveInto(from: string, to: string): Promise<boolean> {
  await fsp.mkdir(to, { recursive: true })
  let emptied = true
  for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)]
    if (entry.isDirectory()) emptied = (await moveInto(source, target)) && emptied
    else if (await exists(target)) emptied = false
    else await move(source, target)
  }
  if (emptied) await fsp.rmdir(from)
  return emptied
}

async function move(source: string, target: string): Promise<void> {
  try {
    await fsp.rename(source, target)
  } catch {
    // Another disk.
    await fsp.copyFile(source, target)
    await fsp.unlink(source)
  }
}

/** `target` becomes a link to the history `source`, which gets the lines only the account had. */
async function shareHistory(source: string, target: string): Promise<void> {
  if (await isLink(target)) return
  if (await exists(target)) {
    const lines = async (file: string): Promise<string[]> => (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean)
    const known = new Set(await lines(source))
    const own = (await lines(target)).filter((line) => !known.has(line))
    if (own.length) await fsp.appendFile(source, own.map((line) => `${line}\n`).join(''))
    await fsp.unlink(target)
  }
  await link(source, target)
}

/** Links `target` to `source` unless something is there already. */
async function linkMissing(source: string, target: string): Promise<void> {
  if (await exists(target)) return
  await link(source, target).catch((e) => logWarn(`account home: could not link ${path.basename(target)}: ${reason(e)}`))
}

async function link(source: string, target: string): Promise<void> {
  if (WINDOWS && !(await isFolder(source))) return
  // A junction needs no privilege on Windows; elsewhere the type is ignored.
  await fsp.symlink(source, target, 'junction')
}

const names = (dir: string): Promise<string[]> => fsp.readdir(dir).catch(() => [])
/** Something is at `file`, if only a broken link. */
const exists = (file: string): Promise<boolean> => fsp.lstat(file).then(() => true, () => false)
const isLink = (file: string): Promise<boolean> => fsp.lstat(file).then((stat) => stat.isSymbolicLink(), () => false)
const isFolder = (file: string): Promise<boolean> => fsp.stat(file).then((stat) => stat.isDirectory(), () => false)

function unlessThere(error: NodeJS.ErrnoException): void {
  if (error.code !== 'EEXIST') throw error
}

// ---- Codex's settings ----

const LOGIN_STORE = 'cli_auth_credentials_store'

/**
 * The default `config.toml` copied into an account's home, with the login kept in the home's own `auth.json` instead of the system
 * keychain all accounts would share. While the default has no config, the last copy stays.
 */
async function mirrorCodexConfig(system: string, home: string): Promise<void> {
  const target = path.join(home, 'config.toml')
  const read = (file: string): Promise<string> => fsp.readFile(file, 'utf8').catch(() => '')
  const [config, copy] = await Promise.all([read(path.join(system, 'config.toml')), read(target)])
  const wanted = config.trim() || !copy ? ownLoginStore(config) : copy
  // The user's settings may hold keys of MCP servers.
  if (wanted !== copy) replaceFile(target, wanted, null, 0o600)
}

function ownLoginStore(config: string): string {
  try {
    return setString(config, [LOGIN_STORE], 'file')
  } catch {
    // Not valid: Codex says so itself, as it does without an account.
    return `${LOGIN_STORE} = "file"\n${config}`
  }
}

// ---- removing ----

/** Removes an account's folder. Its links go first, and as links, so that nothing they point at is touched. */
export async function remove(home: string): Promise<void> {
  await unlinkAll(home)
  await fsp.rm(path.dirname(home), { recursive: true, force: true })
}

async function unlinkAll(dir: string): Promise<void> {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)))
  for (const entry of entries) {
    const at = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) await fsp.unlink(at)
    else if (entry.isDirectory()) await unlinkAll(at)
  }
}
