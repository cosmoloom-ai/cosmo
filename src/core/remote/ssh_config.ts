import fs from 'node:fs'
import path from 'node:path'
import * as home from '../home'

/**
 * The user's OpenSSH configuration (`~/.ssh/config`), read as ssh_config(5) describes it, to offer its hosts as machines and
 * to see where a saved machine really connects. It is never written. What follows a `Match` is left out up to the next
 * `Host`: only `ssh` knows, when it connects, whether it applies.
 */
export interface Block {
  /** Pattern lists that must all match the host (a `Host` line, and those around the `Include` it came from). */
  conditions: string[][]
  /** Keyword in lower case and its arguments as written. */
  settings: [keyword: string, args: string][]
  file: string
}

/** A host of the configuration, with what applies to it. */
export interface HostEntry {
  alias: string
  /** `HostName`, else the alias. */
  hostname: string
  user: string | null
  port: number | null
  proxy_jump: string | null
  proxy_command: string | null
  identity_files: string[]
  /** `ServerAliveInterval` is set. */
  keepalive: boolean
  /** `RemoteCommand` is set: it would replace what Cosmo runs there. */
  remote_command: boolean
  gssapi: boolean
  /** The file whose `Host` line names the alias. */
  source: string
}

/** Includes nested deeper than this are not followed (also ends loops). */
const MAX_DEPTH = 12

const sshDir = (): string => path.join(home.dir(), '.ssh')

export const userConfig = (): string => path.join(sshDir(), 'config')

/** The configuration at `file` in sections, `Include`s read in place (relative ones from `base`). A missing file has none. */
export function parseFile(file: string, base = sshDir()): Block[] {
  const blocks: Block[] = []
  read(file, base, [], true, 0, blocks)
  return blocks
}

function read(file: string, base: string, outer: string[][], active: boolean, depth: number, blocks: Block[]): void {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return
  }
  const open = (conditions: string[][]): Block => {
    const block: Block = { conditions, settings: [], file }
    blocks.push(block)
    return block
  }
  // What comes before the first `Host` applies wherever this file is read; null: in a `Match`.
  let block = active ? open(outer) : null
  for (const line of text.split('\n')) {
    const [, keyword, args] = /^\s*([^\s=#]+)(?:\s*=\s*|\s*)(.*?)\s*$/.exec(line) ?? []
    if (keyword === undefined || args === undefined) continue
    switch (keyword.toLowerCase()) {
      case 'host':
        block = open([...outer, words(args)])
        break
      case 'match':
        block = null
        break
      case 'include': {
        const around = block?.conditions ?? outer
        if (depth < MAX_DEPTH) for (const target of words(args).flatMap((arg) => included(arg, base))) read(target, base, around, block !== null, depth + 1, blocks)
        if (block) block = open(around)
        break
      }
      default:
        block?.settings.push([keyword.toLowerCase(), args])
    }
  }
}

/** The files an `Include` argument names, in order. */
function included(arg: string, base: string): string[] {
  const [cwd, pattern] = /^~[/\\]/.test(arg) ? [home.dir(), arg.slice(2)] : [base, arg]
  if (path.isAbsolute(pattern) || !/[*?[]/.test(pattern)) return path.isAbsolute(pattern) && /[*?[]/.test(pattern) ? glob(pattern) : [path.resolve(cwd, pattern)]
  return glob(pattern, cwd)
}

const glob = (pattern: string, cwd?: string): string[] => fs.globSync(pattern.replaceAll('\\', '/'), { cwd }).sort().map((file) => path.resolve(cwd ?? '', file))

/** The arguments of a line: quotes keep a group together, an unquoted `#` begins a comment. */
function words(args: string): string[] {
  const out: string[] = []
  for (const [word] of args.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)) {
    if (word.startsWith('#')) break
    out.push(word.replace(/"([^"]*)"|'([^']*)'/g, (_, double: string | undefined, single: string | undefined) => double ?? single ?? ''))
  }
  return out
}

/** Whether a pattern (`*` any run, `?` one character) is `name`, in any case. */
function matches(pattern: string, name: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')
  return new RegExp(`^${source}$`, 'is').test(name)
}

/** One plain pattern matches and no `!` pattern does. */
const selects = (patterns: string[], name: string): boolean =>
  patterns.some((p) => !p.startsWith('!') && matches(p, name)) && !patterns.some((p) => p.startsWith('!') && matches(p.slice(1), name))

/** What applies to `alias`, as `ssh` sees it: the first value given for each setting. */
export function resolve(blocks: Block[], alias: string): HostEntry {
  const applying = blocks.filter((b) => b.conditions.every((patterns) => selects(patterns, alias)))
  const settings = applying.flatMap((b) => b.settings)
  const first = (keyword: string): string | null => {
    const found = settings.find(([k]) => k === keyword)
    return found ? (words(found[1])[0] ?? '') : null
  }
  // These two compete: the first one given wins, and `none` means neither.
  const proxy = settings.find(([k]) => k === 'proxyjump' || k === 'proxycommand')
  const via = (keyword: string): string | null => (proxy?.[0] === keyword && proxy[1].toLowerCase() !== 'none' ? proxy[1] : null)
  const port = Number(first('port') ?? NaN)
  const named = (b: Block): boolean => b.conditions.at(-1)?.some((p) => p.toLowerCase() === alias.toLowerCase()) ?? false
  return {
    alias,
    hostname: (first('hostname') || alias).replace(/%[h%]/g, (token) => (token === '%h' ? alias : '%')),
    user: first('user') || null,
    port: Number.isInteger(port) ? port : null,
    proxy_jump: via('proxyjump'),
    proxy_command: via('proxycommand'),
    identity_files: settings.filter(([k]) => k === 'identityfile').flatMap(([, args]) => words(args).slice(0, 1)),
    keepalive: first('serveraliveinterval') !== null,
    remote_command: (first('remotecommand') ?? 'none').toLowerCase() !== 'none',
    gssapi: first('gssapiauthentication')?.toLowerCase() === 'yes',
    source: applying.find(named)?.file ?? ''
  }
}

/** Every host a `Host` line names by itself, once, in the order of the files. */
export function hosts(blocks: Block[]): HostEntry[] {
  const aliases = new Map<string, string>()
  for (const alias of blocks.flatMap((b) => b.conditions.at(-1) ?? [])) {
    if (!/[*?!]/.test(alias) && !aliases.has(alias.toLowerCase())) aliases.set(alias.toLowerCase(), alias)
  }
  return [...aliases.values()].map((alias) => resolve(blocks, alias))
}

export const userHosts = (): HostEntry[] => hosts(parseFile(userConfig()))

/** What the user's configuration says for a host; one it does not name stands for itself. */
export const userResolve = (alias: string): HostEntry => resolve(parseFile(userConfig()), alias)
