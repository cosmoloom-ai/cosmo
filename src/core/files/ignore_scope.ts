import fs from 'node:fs/promises'
import path from 'node:path'
import * as home from '../home'
import { ancestors } from '../util/paths'
import { IgnoreRules } from './ignore_rules'

/**
 * The ignore files that hold for a folder, the nearest first. As in git, `.gitignore` files count up to the top of the
 * repository, then its `.git/info/exclude` and the user's own excludes; `.ignore` files (ripgrep's) go before all of
 * them. A folder without git is treated the same.
 */
export interface Scope {
  parent: Scope | null
  /** Where paths relative to its folder start in absolute ones. */
  start: number
  ignore: IgnoreRules | null
  gitignore: IgnoreRules | null
  exclude: IgnoreRules | null
  /** A repository starts here: what `.gitignore` files above say does not count. */
  repository: boolean
}

const NAMES = ['.ignore', '.gitignore', '.git']

/** Whether a file or folder of this name gives its folder a scope of its own. */
export const changesScope = (name: string): boolean => NAMES.includes(name)

/** `dir` with `/` separators and one at the end: what comes before the paths in it. */
export const asPrefix = (dir: string): string => dir.replaceAll(path.sep, '/').replace(/\/?$/, '/')

/** The scope of `dir`, which has the files `names` (of those `changesScope` knows). */
export async function scopeOf(dir: string, parent: Scope | null, names: readonly string[]): Promise<Scope> {
  const read = async (name: string): Promise<IgnoreRules | null> => (names.includes(name) ? rulesOf(path.join(dir, name)) : null)
  const repository = names.includes('.git')
  const [ignore, gitignore, exclude] = await Promise.all([read('.ignore'), read('.gitignore'), repository ? repositoryExcludes(dir) : null])
  return { parent, start: asPrefix(dir).length, ignore, gitignore, exclude, repository }
}

/** The scope of the folders above `dir`. */
export async function scopeAbove(dir: string): Promise<Scope | null> {
  const above = path.dirname(dir) === dir ? [] : [...ancestors(path.dirname(dir))].reverse()
  const names = await Promise.all(above.map((d) => namesIn(d)))
  let scope: Scope | null = null
  for (const [i, d] of above.entries()) if (names[i]!.length) scope = await scopeOf(d, scope, names[i]!)
  return scope
}

async function namesIn(dir: string): Promise<string[]> {
  const there = await Promise.all(NAMES.map((name) => fs.access(path.join(dir, name)).then(() => true, () => false)))
  return NAMES.filter((_, i) => there[i])
}

/** The user's own excludes, for what no repository holds counted from the folder at `start`. */
export interface UserExcludes {
  rules: IgnoreRules | null
  start: number
}

/**
 * Whether the absolute path `file` is ignored. Only its own name is judged, not the folders above it, so a worktree kept
 * in an ignored folder can be looked at.
 */
export function isIgnored(file: string, isDir: boolean, scope: Scope | null, user: UserExcludes): boolean {
  let gitignore: boolean | null = null
  let exclude: boolean | null = null
  let top: number | null = null
  for (let s = scope; s; s = s.parent) {
    const ignore = s.ignore?.match(file.slice(s.start), isDir) ?? null
    if (ignore !== null) return ignore
    if (top !== null) continue
    gitignore ??= s.gitignore?.match(file.slice(s.start), isDir) ?? null
    exclude ??= s.exclude?.match(file.slice(s.start), isDir) ?? null
    if (s.repository) top = s.start
  }
  return gitignore ?? exclude ?? user.rules?.match(file.slice(top ?? user.start), isDir) ?? false
}

async function rulesOf(file: string): Promise<IgnoreRules | null> {
  try {
    const rules = IgnoreRules.parse(await fs.readFile(file, 'utf8'))
    return rules.isEmpty() ? null : rules
  } catch {
    return null
  }
}

/** `.git/info/exclude`; in a linked worktree `.git` is a file that names its folder, and that one the shared folder. */
async function repositoryExcludes(dir: string): Promise<IgnoreRules | null> {
  const git = path.join(dir, '.git')
  const direct = await rulesOf(path.join(git, 'info/exclude'))
  if (direct) return direct
  try {
    const linked = path.resolve(dir, /^gitdir: (.*)$/m.exec(await fs.readFile(git, 'utf8'))![1]!)
    const shared = path.resolve(linked, (await fs.readFile(path.join(linked, 'commondir'), 'utf8')).trim())
    return await rulesOf(path.join(shared, 'info/exclude'))
  } catch {
    return null
  }
}

/** The user's own excludes: git's `core.excludesFile`, else `git/ignore` in the settings folder. */
export async function userExcludes(): Promise<IgnoreRules | null> {
  const settings = home.isRedirected() || !process.env.XDG_CONFIG_HOME ? path.join(home.dir(), '.config') : process.env.XDG_CONFIG_HOME
  for (const config of [path.join(home.dir(), '.gitconfig'), path.join(settings, 'git/config')]) {
    const text = await fs.readFile(config, 'utf8').catch(() => '')
    const file = [...text.matchAll(/^\s*excludesfile\s*=\s*(?:"(.*?)"|([^#;\r\n]*?))\s*(?:[#;].*)?$/gim)].at(-1)
    const named = file?.[1] ?? file?.[2]
    if (named) return rulesOf(path.resolve(home.dir(), named.replaceAll('\\\\', '\\').replace(/^~(?=[\\/])/, home.dir())))
  }
  return rulesOf(path.join(settings, 'git/ignore'))
}
