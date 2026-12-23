import { Context } from './plugin_runtime/context'
import { programArgs } from './plugins/command'
import {
  type ActionContext,
  type ActionEntry,
  display,
  linkPattern,
  type PaneEntry,
  type PanePlacement,
  Platform,
  platformSupported,
  type PopupSize,
} from './plugins/manifest'
import { appendLog, type HookRun, logHead, pluginEnv, runLogged } from './plugins/run'
import type { Home } from './user_plugins'

export { Context, type TerminalInfo, type WorkspaceInfo, Worktree } from './plugin_runtime/context'

/**
 * What installed plugins do besides event hooks (`plugins.fire`): actions the user runs, panes, commands at Cosmo's start, and handlers
 * of clicked links. Every command gets what it was invoked about in `COSMO_PLUGIN_CONTEXT_JSON` (`Context`) and is logged in the plugin's
 * log. Only plugins that are on and whose manifest is valid take part.
 */

// ---- actions ----------------------------------------------------------------------

/** An installed plugin's action. */
export interface PluginAction {
  plugin_id: string
  plugin_name: string
  enabled: boolean
  /** It runs on this system. */
  supported: boolean
  action: ActionEntry
  run: HookRun
}

/** `plugin.id.action`. */
export const qualified = (plugin: string, local: string): string => `${plugin}.${local}`

export const PluginAction = {
  qualifiedId: ({ plugin_id, action }: PluginAction): string => qualified(plugin_id, action.id),

  /** Whether a menu of `place` offers it. */
  offeredIn: ({ action: { contexts } }: PluginAction, place: ActionContext): boolean => !contexts.length || contexts.includes(place) || contexts.includes('global'),
}

/** Every action of the installed plugins, on or off, by qualified id. */
export function actions(home: Home): PluginAction[] {
  return home
    .list()
    .flatMap(({ entry, manifest }) =>
      (manifest?.actions ?? []).map((action) => ({
        plugin_id: entry.id,
        plugin_name: manifest!.name,
        enabled: entry.enabled,
        supported: platformSupported(action.platforms, manifest!.platforms),
        action,
        run: home.commandRun(entry, action.command),
      })),
    )
    .sort((a, b) => (PluginAction.qualifiedId(a) < PluginAction.qualifiedId(b) ? -1 : 1))
}

/** The actions that can run now. */
export const runnableActions = (home: Home): PluginAction[] => actions(home).filter((action) => action.enabled && action.supported)

/** The action `id` names: qualified, its bare id when only one plugin has it (or of `plugin`), with or without `plugin:` before it. */
export function findAction(home: Home, plugin: string | null, id: string): PluginAction {
  const wanted = id.trim().replace(/^plugin:/, '')
  const only = plugin?.trim()
  if (only && !home.registry().some((entry) => entry.id === only)) throw new Error(`plugin not found: ${only}`)
  const known = actions(home).filter((action) => !only || action.plugin_id === only)
  const exact = known.filter((action) => PluginAction.qualifiedId(action) === wanted)
  const found = exact.length ? exact : known.filter(({ action }) => action.id === wanted)
  const [action] = found
  if (!action) throw new Error(`plugin action not found: ${wanted}`)
  if (found.length > 1) throw new Error(`plugin action id ${wanted} matches more than one action; use plugin.id.action`)
  if (!action.enabled) throw new Error(`plugin ${action.plugin_id} is disabled`)
  if (!action.supported) throw new Error(`action '${PluginAction.qualifiedId(action)}' does not support the current platform (${Platform.current()})`)
  return action
}

/** Run an action to its end. Returns its log line. */
export const invokeAndWait = ({ action, run }: PluginAction, context: Context): Promise<string> =>
  runLogged(run, `action ${action.id}`, { ...pluginEnv(run, context), COSMO_PLUGIN_ACTION_ID: action.id })

/** Start an action. Returns its command, to show. */
export function invoke(action: PluginAction, context: Context): string {
  void invokeAndWait(action, context)
  return display(action.action.command)
}

// ---- links ------------------------------------------------------------------------

/** The handler for a clicked URL: of the plugins by id and their handlers in the manifest's order, the first that matches and whose action runs here. */
export function linkHandler(home: Home, url: string): { action: PluginAction; handler: string } | null {
  const runnable = runnableActions(home)
  for (const { entry, manifest } of home.active()) {
    for (const handler of manifest.link_handlers) {
      const action = runnable.find((a) => a.plugin_id === entry.id && a.action.id === handler.action.trim())
      if (action && platformSupported(handler.platforms, manifest.platforms) && linkPattern(handler)?.test(url)) return { action, handler: handler.id }
    }
  }
  return null
}

/** A clicked URL: when a handler takes it, its action starts and the handler's id is returned; null: open the URL as usual. */
export function handleLink(home: Home, url: string, context: Context): string | null {
  const found = linkHandler(home, url)
  if (!found) return null
  invoke(found.action, { ...context, source: 'link_click', link: { url, handler: found.handler } })
  return found.handler
}

// ---- startup ----------------------------------------------------------------------

/** Start the startup commands of every plugin that is on. Returns how many. */
export function runStartup(home: Home, context: Context): number {
  const runs = home
    .active()
    .flatMap(({ entry, manifest }) => manifest.startup.filter((s) => platformSupported(s.platforms, manifest.platforms)).map((s) => home.commandRun(entry, s.command)))
  for (const run of runs) void runLogged(run, 'startup', { ...pluginEnv(run, { ...context, source: 'startup' }), COSMO_PLUGIN_EVENT: 'startup' })
  return runs.length
}

// ---- panes ------------------------------------------------------------------------

/** An installed plugin's pane. */
export interface PluginPane {
  plugin_id: string
  plugin_name: string
  pane: PaneEntry
}

/** The panes that open on this system, of the plugins that are on. */
export const panes = (home: Home): PluginPane[] =>
  home
    .active()
    .flatMap(({ entry, manifest }) =>
      manifest.panes.filter((pane) => platformSupported(pane.platforms, manifest.platforms)).map((pane) => ({ plugin_id: entry.id, plugin_name: manifest.name, pane })),
    )

/** What a terminal needs to open a plugin's pane. */
export interface PaneLaunch {
  plugin_id: string
  entrypoint: string
  title: string
  placement: PanePlacement
  width: PopupSize | null
  height: PopupSize | null
  program: string
  args: string[]
  /** The plugin's folder. */
  cwd: string
  env: Record<string, string>
}

/** Pane `entrypoint` of a plugin, ready to open, placed as the manifest says or as `placement`. The opening is logged. */
export function paneLaunch(home: Home, plugin: string, entrypoint: string, placement: PanePlacement | null, context: Context): PaneLaunch {
  const id = plugin.trim()
  const found = home.list().find(({ entry }) => entry.id === id)
  if (!found) throw new Error(`plugin not found: ${id}`)
  const { entry, manifest } = found
  if (!manifest) throw new Error(`plugin ${id} manifest is unavailable`)
  if (!entry.enabled) throw new Error(`plugin ${id} is disabled`)
  const pane = manifest.panes.find((p) => p.id === entrypoint.trim())
  if (!pane) throw new Error(`plugin ${id} has no pane ${entrypoint}`)
  if (!platformSupported(pane.platforms, manifest.platforms)) throw new Error(`pane '${pane.id}' does not support the current platform (${Platform.current()})`)

  const run = home.commandRun(entry, pane.command)
  const [program, args] = programArgs(pane.command, run.cwd)
  // It is a terminal of its own, not the one it was opened from.
  const { COSMO_PANE_ID: _, ...env } = pluginEnv(run, context)
  const placed = placement ?? pane.placement
  appendLog(run.log, `${logHead(`pane ${pane.id}`, id, pane.command)} → opened (${placed})\n`)
  const { title, width, height } = pane
  return { plugin_id: id, entrypoint: pane.id, title, placement: placed, width, height, program, args, cwd: run.cwd, env: { ...env, COSMO_PLUGIN_ENTRYPOINT_ID: pane.id } }
}
