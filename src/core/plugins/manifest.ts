import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { compileRegex } from '../regex'
import { fields, list, oneOf, optStr, str } from '../util/fields'
import { reason } from '../util/paths'
import { compareVersions, parseVersion, VERSION } from '../version'

/**
 * A plugin's manifest, `cosmo-plugin.toml` or `plugin.json` in its folder:
 *
 * ```toml
 * id = "example.notify"
 * name = "Notify"
 * version = "0.1.0"
 * min_cosmo_version = "0.1.0"
 * platforms = ["linux", "macos", "windows"]
 * skills = ["notify-rules"]
 *
 * [[events]]            # or [[hooks]]
 * on = "task_done"      # or event = "task_done"
 * command = ["node", "notify.js"]
 * ```
 */

const EVENTS = [
  'run_started',
  'run_finished',
  'run_failed',
  'task_done',
  'inbox_new',
  /** Opened in this Cosmo (not one restored at start). */
  'workspace.created',
  'workspace.closed',
  /** Came to the front. */
  'workspace.focused',
  'worktree.created',
  'worktree.removed',
  /** A pane is a terminal or an agent session. */
  'pane.created',
  'pane.closed',
  /** An agent became idle, working, blocked or done. */
  'pane.agent_status_changed',
] as const

/** What a hook can listen to. */
export type Event = (typeof EVENTS)[number]
export const Event = { ALL: EVENTS as readonly Event[] }

const PLATFORMS = ['linux', 'macos', 'windows'] as const
export type Platform = (typeof PLATFORMS)[number]
export const Platform = {
  current: (): Platform => (process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'),
}

/** An argv, started without a shell (`$VAR`, `&`, `|` stay as they are), or a command line for the shell. */
export type HookCommand = string | string[]

export interface CommandEntry {
  command: HookCommand
  /** Where it runs, in place of the plugin's own list. */
  platforms: Platform[] | null
}

export interface Hook extends CommandEntry {
  /** One Cosmo fires (`Event`), or a name it does not know. */
  event: string
}

const ACTION_CONTEXTS = ['global', 'workspace', 'tab', 'pane', 'agent', 'selection'] as const
/** Where an action is offered (`agent`: an agent session's menu). */
export type ActionContext = (typeof ACTION_CONTEXTS)[number]

/** A command the user runs from the palette, a key, a menu, a link handler or `cosmo plugin action invoke`. */
export interface ActionEntry extends CommandEntry {
  /** Local to the plugin, without dots: outside it the action is `plugin.id.action`. */
  id: string
  title: string
  description: string | null
  /** Empty: everywhere. */
  contexts: ActionContext[]
}

const PLACEMENTS = ['overlay', 'popup', 'split', 'tab', 'zoomed'] as const
/** `overlay`: a temporary zoomed pane over the active one; `popup`: a modal window. */
export type PanePlacement = (typeof PLACEMENTS)[number]
export const PanePlacement = {
  parse: (text: string): PanePlacement | null => PLACEMENTS.find((p) => p === text.trim().toLowerCase()) ?? null,
}

/** A popup's width or height: terminal cells, or a share of the window (`"80%"`). */
export type PopupSize = number | string
export const PopupSize = {
  /** In pixels, of `total` and with cells of `cell`; null when it is no size. */
  of(size: PopupSize, total: number, cell: number): number | null {
    const [, value, percent] = /^\s*(\d+(?:\.\d+)?)\s*(%?)\s*$/.exec(String(size)) ?? []
    const n = Number(value)
    if (percent) return n > 0 && n <= 100 ? (total * n) / 100 : null
    return Number.isInteger(n) ? n * cell : null
  },
}

/** A terminal that runs the plugin's command. */
export interface PaneEntry extends CommandEntry {
  id: string
  title: string
  description: string | null
  placement: PanePlacement
  width: PopupSize | null
  height: PopupSize | null
}

/** A clicked URL that matches `pattern` runs `action` of the same plugin instead of opening the browser. */
export interface LinkHandler {
  id: string
  title: string
  pattern: string
  action: string
  platforms: Platform[] | null
}

export interface PluginManifest {
  id: string
  name: string
  description: string
  version: string
  /** The oldest Cosmo it works with. */
  min_cosmo_version: string | null
  /** Where it runs; null: not declared. */
  platforms: Platform[] | null
  /** Names of its skills (`skills/<name>/SKILL.md`). */
  skills: string[]
  hooks: Hook[]
  /** Run in order in a new installation. */
  build: CommandEntry[]
  /** Run once when Cosmo starts. */
  startup: CommandEntry[]
  actions: ActionEntry[]
  panes: PaneEntry[]
  link_handlers: LinkHandler[]
}

// ---- reading ----------------------------------------------------------------------

const text = (raw: unknown): string => str(raw)
const platforms = (raw: unknown): Platform[] | null => (raw === undefined || raw === null ? null : list(raw, (p) => oneOf(p, PLATFORMS)))
const command = (raw: unknown): HookCommand => (Array.isArray(raw) ? raw.map(text) : str(raw))
const size = (raw: unknown): PopupSize | null => (raw === undefined || raw === null ? null : typeof raw === 'number' ? raw : str(raw))

/** What an action, a pane and a link handler share. */
const named = (f: Record<string, unknown>) => ({ id: str(f.id), title: str(f.title), platforms: platforms(f.platforms) })

function commandEntry(raw: unknown): CommandEntry {
  const f = fields(raw)
  return { command: command(f.command), platforms: platforms(f.platforms) }
}

function hook(raw: unknown): Hook {
  const f = fields(raw)
  return { event: str(f.event ?? f.on), ...commandEntry(raw) }
}

function action(raw: unknown): ActionEntry {
  const f = fields(raw)
  return { ...named(f), command: command(f.command), description: optStr(f.description), contexts: list(f.contexts, (c) => oneOf(c, ACTION_CONTEXTS)) }
}

function pane(raw: unknown): PaneEntry {
  const f = fields(raw)
  const placement = oneOf(f.placement ?? 'overlay', PLACEMENTS)
  return { ...named(f), command: command(f.command), description: optStr(f.description), placement, width: size(f.width), height: size(f.height) }
}

function linkHandler(raw: unknown): LinkHandler {
  const f = fields(raw)
  return { ...named(f), pattern: str(f.pattern), action: str(f.action) }
}

export const PluginManifest = {
  /** Throws when a field has another type than it should. */
  from(raw: unknown): PluginManifest {
    const f = fields(raw)
    return {
      id: str(f.id ?? '').trim(),
      name: str(f.name ?? ''),
      description: str(f.description ?? ''),
      version: str(f.version ?? ''),
      min_cosmo_version: optStr(f.min_cosmo_version),
      platforms: platforms(f.platforms),
      skills: list(f.skills, text),
      hooks: [...list(f.hooks, hook), ...list(f.events, hook)],
      build: list(f.build, commandEntry),
      startup: list(f.startup, commandEntry),
      actions: list(f.actions, action),
      panes: list(f.panes, pane),
      link_handlers: list(f.link_handlers, linkHandler),
    }
  },
}

export const MANIFEST_TOML = 'cosmo-plugin.toml'
export const MANIFEST_JSON = 'plugin.json'

/** The manifest file in a plugin's folder. */
export const manifestFile = (dir: string): string | null =>
  [MANIFEST_TOML, MANIFEST_JSON].map((name) => path.join(dir, name)).find((file) => statSync(file, { throwIfNoEntry: false })?.isFile()) ?? null

export function readManifest(file: string): PluginManifest {
  try {
    const content = readFileSync(file, 'utf8')
    return PluginManifest.from(file.toLowerCase().endsWith('.toml') ? parseToml(content) : JSON.parse(content))
  } catch (e) {
    throw new Error(`${file} is not a valid plugin manifest: ${reason(e)}`)
  }
}

// ---- checking ---------------------------------------------------------------------

/** Whether something runs on this computer: by its own `platforms` when it declares them, else by the plugin's; undeclared is everywhere. */
export const platformSupported = (item: Platform[] | null, plugin: Platform[] | null): boolean => (item ?? plugin)?.includes(Platform.current()) ?? true

/** Refuse a plugin that needs a newer Cosmo. */
export function checkMinVersion(min: string | null): void {
  if (min === null) return
  if (!parseVersion(min)) throw new Error(`min_cosmo_version must be a version like ${VERSION}, not \`${min}\``)
  if (compareVersions(min, VERSION) > 0) throw new Error(`plugin requires Cosmo ${min.trim()} or newer; this Cosmo is ${VERSION}`)
}

const isCommand = (c: HookCommand): boolean => (typeof c === 'string' ? c.trim() !== '' : c.length > 0 && c.every(Boolean))

/** Check a manifest before the plugin is linked or installed. Returns notes that do not stop it. */
export function checkManifest(m: PluginManifest): string[] {
  const refuse = (why: string): never => {
    throw new Error(why)
  }
  if (!/^[A-Za-z0-9.:_-]{1,120}$/.test(m.id)) refuse(`plugin id \`${m.id}\` is not valid: use letters, digits, \`.\`, \`:\`, \`_\` and \`-\``)
  for (const field of ['name', 'version'] as const) if (!m[field].trim()) refuse(`the manifest needs a ${field}`)
  checkMinVersion(m.min_cosmo_version)
  const parts = [m, ...m.hooks, ...m.build, ...m.startup, ...m.actions, ...m.panes, ...m.link_handlers]
  if (parts.some((part) => part.platforms?.length === 0)) refuse('an empty `platforms` list matches no system; leave it out to mean every system')

  for (const h of m.hooks) if (!isCommand(h.command)) refuse(`the \`${h.event}\` hook has an empty command`)
  m.build.forEach((step, i) => isCommand(step.command) || refuse(`build step ${i + 1} has an empty command`))
  if (!m.startup.every((s) => isCommand(s.command))) refuse('a startup command is empty')

  checkNamed('action', m.actions)
  checkNamed('pane', m.panes)
  checkNamed('link handler', m.link_handlers)
  for (const a of m.actions) if (!isCommand(a.command)) refuse(`action \`${a.id}\` has an empty command`)
  for (const p of m.panes) {
    if (!isCommand(p.command)) refuse(`pane \`${p.id}\` has an empty command`)
    const sizes = [p.width, p.height].filter((s) => s !== null)
    if (sizes.length && p.placement !== 'popup') refuse(`pane \`${p.id}\`: width and height apply to popup panes only`)
    if (sizes.some((s) => PopupSize.of(s, 100, 1) === null)) refuse(`pane \`${p.id}\`: width and height are a number of cells or a percentage such as "80%"`)
  }
  for (const l of m.link_handlers) {
    if (!l.pattern.trim()) refuse(`link handler \`${l.id}\` has no pattern`)
    if (!linkPattern(l)) refuse(`link handler \`${l.id}\`: the pattern is not a valid regular expression`)
    if (!m.actions.some((a) => a.id === l.action.trim())) refuse(`link handler \`${l.id}\` runs \`${l.action}\`, which the plugin doesn't define`)
  }

  const unknown = m.hooks.filter((h) => !Event.ALL.includes(h.event as Event)).map((h) => `event \`${h.event}\` is not one Cosmo fires`)
  const undeclared = [
    ...(m.platforms ? [] : ['no `platforms` declared: the systems it supports are unknown']),
    ...(m.min_cosmo_version ? [] : ['no `min_cosmo_version` declared']),
  ]
  return [...unknown, ...undeclared]
}

/** Ids without dots (so that `plugin.id.action` splits at its last one), each once, and titles. */
function checkNamed(kind: string, all: readonly { id: string; title: string }[]): void {
  const seen = new Set<string>()
  for (const { id, title } of all) {
    if (!/^[A-Za-z0-9:_-]{1,120}$/.test(id)) throw new Error(`${kind} id \`${id}\` is not valid: use letters, digits, \`:\`, \`_\` and \`-\` (no dots)`)
    if (!title.trim()) throw new Error(`${kind} \`${id}\` has no title`)
    if (seen.has(id)) throw new Error(`two ${kind}s share the id \`${id}\``)
    seen.add(id)
  }
}

/** A handler's pattern, ready to match; null when it is not valid. */
export function linkPattern(handler: LinkHandler): RegExp | null {
  try {
    return compileRegex(handler.pattern.trim())
  } catch {
    return null
  }
}

// ---- preview ----------------------------------------------------------------------

export type PreviewKind = 'build' | 'startup' | 'action' | 'event' | 'pane' | 'link handler'

/** One thing a plugin can run. */
export interface PreviewLine {
  kind: PreviewKind
  /** The build step (`1/2`), the event, or the id of the action, pane or link handler. */
  name: string
  title: string
  /** The command; for a link handler `pattern → action`. */
  command: string
  /** Runs on this computer's system. */
  supported: boolean
}

/** Everything a plugin can run, for the user to see before installing it. */
export function previewLines(m: PluginManifest): PreviewLine[] {
  const line = (kind: PreviewKind, part: { platforms: Platform[] | null }, name: string, title: string, shown: string): PreviewLine => ({
    ...{ kind, name, title, command: shown },
    supported: platformSupported(part.platforms, m.platforms),
  })
  return [
    ...m.build.map((b, i) => line('build', b, `${i + 1}/${m.build.length}`, '', display(b.command))),
    ...m.startup.map((s) => line('startup', s, '', '', display(s.command))),
    ...m.actions.map((a) => line('action', a, a.id, a.title, display(a.command))),
    ...m.hooks.map((h) => line('event', h, h.event, '', display(h.command))),
    ...m.panes.map((p) => line('pane', p, p.id, p.title, display(p.command))),
    ...m.link_handlers.map((l) => line('link handler', l, l.id, l.title, `${l.pattern} → ${l.action}`)),
  ]
}

/** A command for previews and logs: the line, or the argv with quotes around what has spaces. */
export const display = (c: HookCommand): string => (typeof c === 'string' ? c : c.map((arg) => (!arg || /\s/.test(arg) ? `"${arg}"` : arg)).join(' '))
