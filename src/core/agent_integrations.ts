import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'smol-toml'
import { catalogueLabel } from './detect'
import * as home from './home'
import { resourceText } from './resources_dir'
import { decodeUtf8, readIfThere, replaceFile } from './store/files'
import { tomlString } from './toml_edit'
import { locate, swapIn } from './trust'
import { reason } from './util/paths'

/**
 * A small hook script or plugin in an agent's own configuration, which tells the Cosmo terminal the agent runs in what it is doing and
 * which of its sessions it is in (`agent_report`). Written only when the user asks for it, and taken out again without a trace. A file
 * Cosmo wrote names itself on one of its first lines (`@cosmo-integration <agent> <version>`); any other is never touched.
 */
export type Target = 'pi' | 'opencode' | 'kilo' | 'kimi' | 'grok'

export type Status =
  /** The agent has no configuration folder: it is not installed. */
  | { kind: 'no_agent' }
  | { kind: 'missing' }
  | { kind: 'installed' }
  | { kind: 'outdated'; installed: number }

/** The version of the files this Cosmo writes. */
export const VERSION = 2

interface TargetSpec {
  /** Other words for the agent. */
  aliases: string[]
  /** The agent's configuration folder. */
  folder: () => string
  /** The file that carries the integration, in that folder. */
  file: string
  /** Its shipped text, in `resources/agent_integrations`. */
  source: string
  /** It tells the agent's state, not only its session. */
  reports_state: boolean
}

const SCRIPT = process.platform === 'win32' ? '.ps1' : '.sh'

const TARGETS: Record<Target, TargetSpec> = {
  pi: {
    aliases: [],
    folder: () => named('PI_CODING_AGENT_DIR') ?? path.join(home.dir(), '.pi', 'agent'),
    file: path.join('extensions', 'cosmo-agent-state.ts'),
    source: 'pi.ts',
    reports_state: true
  },
  opencode: {
    aliases: ['open-code'],
    folder: () => named('OPENCODE_CONFIG_DIR') ?? path.join(configHome(), 'opencode'),
    file: path.join('plugins', 'cosmo-agent-state.js'),
    source: 'opencode.js',
    reports_state: true
  },
  kilo: {
    aliases: ['kilocode', 'kilo-code'],
    folder: () => path.join(configHome(), 'kilo'),
    file: path.join('plugin', 'cosmo-agent-state.js'),
    source: 'kilo.js',
    reports_state: true
  },
  kimi: {
    aliases: ['kimi-code'],
    folder: () => named('KIMI_CODE_HOME') ?? path.join(home.dir(), '.kimi-code'),
    file: path.join('hooks', `cosmo-agent-state${SCRIPT}`),
    source: `kimi${SCRIPT}`,
    reports_state: true
  },
  grok: {
    aliases: [],
    folder: () => named('GROK_CONFIG_DIR') ?? named('GROK_HOME') ?? path.join(home.dir(), '.grok'),
    file: path.join('hooks', `cosmo-agent-state${SCRIPT}`),
    source: `grok${SCRIPT}`,
    reports_state: false
  }
}

/** The folder a variable names, with `~` for the home folder. */
function named(variable: string): string | null {
  const value = process.env[variable]
  if (!value) return null
  return /^~(?=$|[/\\])/.test(value) ? path.join(home.dir(), value.slice(1)) : value
}

const configHome = (): string => named('XDG_CONFIG_HOME') ?? path.join(home.dir(), '.config')

const ALL = Object.keys(TARGETS) as Target[]

export const Target = {
  all: (): readonly Target[] => ALL,
  parse(text: string): Target | null {
    const word = text.trim().toLowerCase()
    return ALL.find((target) => target === word || TARGETS[target].aliases.includes(word)) ?? null
  },
  /** The integration of a catalogue agent. */
  forAgent: (id: string): Target | null => Target.parse(catalogueLabel(id) ?? id),
  reportsState: (target: Target): boolean => TARGETS[target].reports_state,
  folder: (target: Target): string => TARGETS[target].folder(),
  mainFile: (target: Target): string => path.join(TARGETS[target].folder(), TARGETS[target].file)
}

// ---- where an integration stands ----

/** Nothing counts as installed that the agent would not run: its settings must name the script, too. */
export function status(target: Target): Status {
  if (!isFolder(Target.folder(target))) return { kind: 'no_agent' }
  const installed = versionOf(target)
  if (installed === null || !isHooked(target)) return { kind: 'missing' }
  return installed >= VERSION ? { kind: 'installed' } : { kind: 'outdated', installed }
}

const isFolder = (dir: string): boolean => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false

/** The version of the main file, if Cosmo wrote it. The first one named itself on two lines. */
function versionOf(target: Target): number | null {
  const head = readIfThere(Target.mainFile(target))?.toString('utf8').split('\n').slice(0, 12).join('\n') ?? ''
  const tag = /@cosmo-integration\s+(\S+)\s+(\d+)/.exec(head)
  const agent = tag?.[1] ?? /COSMO_INTEGRATION_ID=(\S+)/.exec(head)?.[1]
  const version = tag?.[2] ?? /COSMO_INTEGRATION_VERSION=(\d+)/.exec(head)?.[1]
  return agent === target && version ? Number(version) : null
}

function isHooked(target: Target): boolean {
  if (target === 'kimi') return STARTS.some((start) => readIfThere(kimiConfig())?.includes(start))
  if (target === 'grok') return readIfThere(grokHooks())?.includes(path.basename(Target.mainFile('grok'))) ?? false
  return true
}

// ---- installing and removing ----

/** Writes the integration, or brings it up to date. Returns the files written. */
export function install(target: Target): string[] {
  const folder = Target.folder(target)
  if (!isFolder(folder)) throw new Error(`no ${target} configuration folder at ${folder}: install ${target} first`)
  const main = Target.mainFile(target)
  if (fs.existsSync(main) && versionOf(target) === null) throw new Error(`${main} is not Cosmo's file; move it away first`)
  replaceFile(main, resourceText(`agent_integrations/${TARGETS[target].source}`), null, main.endsWith('.sh') ? 0o755 : 0o644)
  if (target === 'kimi') {
    editKimiConfig((text) => withBlock(text, main))
    return [main, kimiConfig()]
  }
  if (target === 'grok') {
    // Grok reads every hooks/*.json, so Cosmo's hook has a file of its own.
    const hook = { type: 'command', command: hookCommand(main, 'session'), timeout: 10 }
    replaceFile(grokHooks(), JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } }, null, 2))
    return [main, grokHooks()]
  }
  return [main]
}

/** Takes out exactly what `install` wrote. Returns the files removed or changed. */
export function uninstall(target: Target): string[] {
  const changed: string[] = []
  const remove = (file: string): void => {
    fs.rmSync(file)
    changed.push(file)
  }
  // What runs the script goes before the script.
  if (target === 'kimi' && editKimiConfig(withoutBlock)) changed.push(kimiConfig())
  if (target === 'grok' && isHooked(target)) remove(grokHooks())
  if (versionOf(target) !== null) remove(Target.mainFile(target))
  return changed
}

/** How an agent runs the hook script with one argument. */
const hookCommand = (script: string, what: string): string =>
  process.platform === 'win32' ? `powershell -NoProfile -ExecutionPolicy Bypass -File "${script}" ${what}` : `sh '${script.replaceAll("'", `'\\''`)}' ${what}`

const grokHooks = (): string => path.join(Target.folder('grok'), 'hooks', 'cosmo.json')

// ---- Kimi's hooks: a marked block at the end of its config.toml ----

const kimiConfig = (): string => path.join(Target.folder('kimi'), 'config.toml')

const BLOCK = { start: '# --- cosmo: kimi hooks (begin; managed by cosmo integration) ---', end: '# --- cosmo: kimi hooks (end) ---' }
/** The first version's. */
const OLD_BLOCK = { start: '# >>> cosmo kimi integration', end: '# <<< cosmo kimi integration' }
const STARTS = [BLOCK.start, OLD_BLOCK.start]
const ENDS = [BLOCK.end, OLD_BLOCK.end]

/** Kimi's event, the tools it is about, and what the script reports. */
const KIMI_HOOKS: [event: string, matcher: string | null, what: string][] = [
  ['SessionStart', null, 'session'],
  ['UserPromptSubmit', null, 'working'],
  // The tool that puts a question to the user.
  ['PreToolUse', '^AskUserQuestion$', 'blocked'],
  ['PostToolUse', '^AskUserQuestion$', 'working'],
  ['PostToolUseFailure', '^AskUserQuestion$', 'working'],
  ['PermissionRequest', null, 'blocked'],
  ['PermissionResult', null, 'working'],
  ['SubagentStart', null, 'working'],
  ['PreCompact', null, 'working'],
  ['Stop', null, 'idle'],
  ['Interrupt', null, 'idle']
]

/** Everything around the block stays as it is, line ends included. */
function withoutBlock(text: string): string {
  const lines = text.split(/(?<=\n)/)
  const kept: string[] = []
  let inside = false
  for (const line of lines) {
    const marker = line.trim()
    if (STARTS.includes(marker)) {
      if (inside) break
      inside = true
    } else if (inside) inside = !ENDS.includes(marker)
    else kept.push(line)
  }
  // All that follows would go with it.
  if (inside) throw new Error(`Cosmo's block in Kimi's config.toml has no end line (\`${BLOCK.end}\`); take the block out by hand`)
  return kept.length === lines.length ? text : kept.join('').replace(/(\r?\n)\s*$/, '$1')
}

function withBlock(text: string, script: string): string {
  const own = withoutBlock(text)
  const eol = own.includes('\r\n') ? '\r\n' : '\n'
  const hooks = KIMI_HOOKS.flatMap(([event, matcher, what]) => [
    '[[hooks]]',
    `event = ${tomlString(event)}`,
    ...(matcher ? [`matcher = ${tomlString(matcher)}`] : []),
    `command = ${tomlString(hookCommand(script, what))}`,
    'timeout = 10',
    ''
  ])
  const before = own && (own.endsWith('\n') ? own : own + eol) + eol
  return before + [BLOCK.start, ...hooks, BLOCK.end, ''].join(eol)
}

const TRIES = 3

/** Returns whether the file changed. One that cannot be read, or would not be valid afterwards, is left alone with an error. */
function editKimiConfig(edit: (text: string) => string): boolean {
  const file = kimiConfig()
  const located = locate(file)
  if (located.kind === 'broken') throw new Error(`cannot read ${file}`)
  const target = located.kind === 'at' ? located.value : file
  for (let i = 0; i < TRIES; i++) {
    const raw = readIfThere(target)
    const text = raw ? decodeUtf8(raw) : ''
    if (text === null) throw new Error(`${file} is not UTF-8`)
    const edited = edit(text)
    if (edited === text) return false
    try {
      parse(edited.replace(/^\uFEFF/, ''))
    } catch (e) {
      throw new Error(`${file} would not be valid TOML (${reason(e)}); it was left as it is`, { cause: e })
    }
    if (swapIn(target, Buffer.from(edited), raw, 0o600)) return true
  }
  throw new Error(`${file} keeps changing; try again`)
}
