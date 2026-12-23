import { tokenize } from '../editor_settings'
import { readEntry } from './entries'
import { cleanName, type Draft, type Pair } from './model'
import { nameFromCommand, nameFromUrl } from './names'

/**
 * "Custom server": reading what the user pastes into servers. Taken are a server's URL, the command line that starts a server
 * (variables first if it needs them), a JSON block as other tools keep servers in (`mcpServers`, `servers`, a bare name → entry map,
 * or one entry), and the agents' own add commands: `claude mcp add`, `claude mcp add-json` and `codex mcp add` (any number of lines;
 * other lines are ignored).
 */

/** The servers in `text`, in order; an error says why none could be read. */
export function parse(text: string): Draft[] {
  text = text.trim()
  if (!text) throw new Error("paste a server's URL, the command that starts it, a JSON block of servers, or `claude mcp add` / `codex mcp add` lines")
  if (text.startsWith('{')) return fromJson(text)
  // A command written over several lines, as docs do.
  const joined = text.replace(/\\\r?\n\s*/g, ' ')
  const drafts = joined.split('\n').map((line) => fromAddLine(line.trim())).filter((draft) => draft !== null)
  if (drafts.length) return drafts
  if (isUrl(joined) && !/\s/.test(joined)) return [{ name: nameFromUrl(joined), kind: { kind: 'http', url: joined, headers: [] } }]
  return [fromCommandLine(joined)]
}

const isUrl = (text: string): boolean => /^https?:\/\//i.test(text)

/** A word that sets a variable: `NAME=value` with a shell-valid name. */
function assignment(word: string): Pair | null {
  const found = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(word)
  return found && [found[1]!, found[2]!]
}

/** `NAME=value … program args…`. */
function fromCommandLine(text: string): Draft {
  const words = tokenize(text)
  const split = words.findIndex((word) => !assignment(word))
  if (split < 0) throw new Error('only variables, no command to start')
  const [command, ...args] = words.slice(split) as [string, ...string[]]
  return { name: nameFromCommand(command, args), kind: { kind: 'command', command, args, env: words.slice(0, split).map((word) => assignment(word)!) } }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parseJson(text: string, problem: string): unknown {
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new Error(`${problem} (${(e as Error).message})`)
  }
}

function fromJson(text: string): Draft[] {
  const block = parseJson(text, 'that block is not valid JSON') as Record<string, unknown>
  const isOneEntry = ['command', 'url', 'httpUrl', 'serverUrl'].some((key) => key in block)
  const servers = [block.mcpServers, block.servers].find(isObject) ?? (isOneEntry ? { '': block } : block)
  const drafts: Draft[] = []
  const refused: string[] = []
  for (const [name, raw] of Object.entries(servers)) {
    const entry = readEntry(name, raw, 'pasted')
    if (entry) drafts.push(entry.draft)
    else refused.push(name || 'the server')
  }
  if (drafts.length) return drafts
  if (!refused.length) throw new Error('that block lists no servers')
  throw new Error(`Cosmo can't take ${refused.join(', ')} as written: an SSE server, a value filled in from a variable, or a setting Cosmo doesn't pass on`)
}

// ---- the agents' own add commands -----------------------------------------------

/** One `claude mcp add…` / `codex mcp add` line; `null` for any other line. */
function fromAddLine(line: string): Draft | null {
  const agent = /^(claude|codex)\s+mcp\s+add(-json)?(\s|$)/.exec(line)
  if (!agent || (agent[1] === 'codex' && agent[2])) return null
  const words = tokenize(line).slice(3)
  if (agent[2]) return fromAddJson(words)
  return fromAdd(words, agent[1] === 'codex' ? CODEX_OPTIONS : CLAUDE_OPTIONS)
}

/** `claude mcp add-json <name> '<json>'`. */
function fromAddJson(words: string[]): Draft {
  const [name, json] = words.filter((word, i) => !word.startsWith('-') && !['-s', '--scope'].includes(words[i - 1] ?? ''))
  if (name === undefined || json === undefined) throw new Error("write it as: claude mcp add-json <name> '<json>'")
  const entry = readEntry(name, parseJson(json, `the JSON of ${name} is not valid`), 'pasted')
  if (!entry) throw new Error(`Cosmo can't take ${name} as written`)
  return entry.draft
}

interface AddOptions {
  env: Pair[]
  headers: Pair[]
  transport?: string
  url?: string
}

type OptionReader = (options: AddOptions, value: string) => void

const readEnv: OptionReader = (options, value) => {
  const pair = assignment(value)
  if (!pair) throw new Error(`${value}: write a variable as NAME=value`)
  options.env.push(pair)
}
const readHeader: OptionReader = (options, value) => {
  const colon = value.indexOf(':')
  if (colon < 0) throw new Error(`${value}: write a header as "Name: value"`)
  options.headers.push([value.slice(0, colon).trim(), value.slice(colon + 1).trim()])
}
const readTransport: OptionReader = (options, value) => void (options.transport = value.toLowerCase())
const readUrl: OptionReader = (options, value) => void (options.url = value)
/** An option whose value Cosmo has no use for. */
const ignore: OptionReader = () => {}

/** The options that take a value; any other is a switch Cosmo has no use for. */
const CLAUDE_OPTIONS: Record<string, OptionReader> = {
  ...{ '-e': readEnv, '--env': readEnv, '-H': readHeader, '--header': readHeader, '-t': readTransport, '--transport': readTransport },
  ...{ '-s': ignore, '--scope': ignore, '--client-id': ignore, '--callback-port': ignore },
}
const CODEX_OPTIONS: Record<string, OptionReader> = { '-e': readEnv, '--env': readEnv, '--url': readUrl, '--bearer-token-env-var': ignore }

/**
 * `claude mcp add [options] <name> <url | command> [args…]` (a `--` may come before the command) or
 * `codex mcp add <name> [--env K=V]… (--url <url> | -- <command> [args…])`.
 */
function fromAdd(words: string[], readers: Record<string, OptionReader>): Draft {
  const options: AddOptions = { env: [], headers: [] }
  const plain: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    // Once the command has begun, its own options are its business; a URL may still be followed by headers.
    const isCommandWord = plain.length >= 2 && !isUrl(plain[1]!)
    if (word === '--' || isCommandWord) {
      plain.push(...words.slice(word === '--' ? i + 1 : i))
      break
    }
    if (!word.startsWith('-')) {
      plain.push(word)
      continue
    }
    const [, flag, attached] = /^(--[^=]+)=([\s\S]*)$/.exec(word) ?? [word, word]
    const read = readers[flag!]
    if (!read) continue
    const value = attached ?? words[++i]
    if (value === undefined) throw new Error(`${flag} needs a value`)
    read(options, value)
  }
  return addedServer(plain, options)
}

function addedServer([rawName, ...rest]: string[], { env, headers, transport, url }: AddOptions): Draft {
  if (rawName === undefined) throw new Error('the line names no server')
  const name = cleanName(rawName)
  if (!name) throw new Error("the line's server name has no letters or digits")
  if (transport === 'sse') throw new Error(`${name} is an SSE server; Cosmo's servers speak streamable HTTP`)
  const [command, ...args] = rest
  if (url !== undefined || transport === 'http' || (args.length === 0 && isUrl(command ?? ''))) {
    const address = url ?? command
    if (address === undefined) throw new Error(`${name}: the URL is missing`)
    return { name, kind: { kind: 'http', url: address, headers } }
  }
  if (command === undefined) throw new Error(`${name}: the command is missing`)
  return { name, kind: { kind: 'command', command, args, env } }
}
