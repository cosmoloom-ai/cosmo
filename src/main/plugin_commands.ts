import { paneSession } from '../core/panes'
import * as runtime from '../core/plugin_runtime'
import type { PanePlacement } from '../core/plugins/manifest'
import { Home } from '../core/user_plugins'
import type { PluginAbout, PluginOffers } from '../shared/plugins'
import { FLOATING, type TerminalKey } from '../shared/terminals'
import type { App } from './app'

/** What a plugin's command is told of where it was called. */
export function contextOf(app: App, { root, run: id, shell, selection }: PluginAbout, source: string): runtime.Context {
  if (root === null) return { source }
  const run = id ? app.sessions.run(root, id) : null
  const terminal = run ? { id: run.id, cwd: run.cwd, agent: run.agent } : shell && { id: paneSession(shell) ?? shell, cwd: app.terminals.folder({ root, id: shell }) }
  return { ...runtime.Context.forWorkspace(root, source), ...(terminal && { terminal }), ...(selection && { selection }) }
}

/** What the plugins that are on can do here. */
export const offers = (): PluginOffers => ({
  actions: runtime.runnableActions(Home.user()).map((one) => ({ id: runtime.PluginAction.qualifiedId(one), title: one.action.title, plugin: one.plugin_name, contexts: one.action.contexts })),
  panes: runtime.panes(Home.user()).map(({ plugin_id, plugin_name, pane }) => ({ plugin_id, id: pane.id, title: pane.title, plugin: plugin_name }))
})

/** Opens a plugin's terminal: beside the one the user looks at when it is made for that, else in a tab of its own. */
export function openPane(app: App, plugin: string, entrypoint: string, placement: PanePlacement | null, about: PluginAbout): TerminalKey & { launch: runtime.PaneLaunch } {
  const launch = runtime.paneLaunch(Home.user(), plugin, entrypoint, placement, contextOf(app, about, 'pane'))
  const root = about.root ?? FLOATING
  const beside = launch.placement === 'split' && about.shell ? { beside: about.shell, axis: 'row' as const, before: false } : null
  const id = app.terminals.run(root, launch.cwd, { command: [launch.program, launch.args], env: Object.entries(launch.env), name: launch.title }, beside)
  return { root, id, launch }
}
