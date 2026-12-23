import { invalid } from '../../../core/pane_api/errors'
import * as runtime from '../../../core/plugin_runtime'
import { display, PanePlacement } from '../../../core/plugins/manifest'
import { Home } from '../../../core/user_plugins'
import type { PluginAbout } from '../../../shared/plugins'
import { contextOf, openPane } from '../../plugin_commands'
import type { Desk, Methods } from '../method'

/** `cosmo plugin …` where it needs the window. */
export function pluginMethods({ app, rooms }: Desk): Methods {
  /** What the window shows: a plugin's command is about that. */
  const about = (selection: string | null = null): PluginAbout => {
    const root = app.workspaces.onScreen
    const [shell, seen] = [rooms.onScreen(), app.sessions.onScreen]
    return { root, run: seen?.root === root ? seen.id : null, shell: shell?.root === root ? shell.id : null, selection }
  }

  return {
    'plugin.pane.open'(params) {
      const word = params.text('placement')
      const placement = word === null ? null : PanePlacement.parse(word)
      if (word !== null && !placement) throw invalid('`placement` is overlay, popup, split, tab or zoomed')
      const { root, id, launch } = openPane(app, params.need('plugin_id'), params.need('entrypoint'), placement, about())
      rooms.showTerminal({ root, id })
      return { plugin_id: launch.plugin_id, entrypoint: launch.entrypoint, placement: launch.placement }
    },
    'plugin.action.list': () => runtime.actions(Home.user()).map((one) => ({
      id: runtime.PluginAction.qualifiedId(one), title: one.action.title, description: one.action.description, enabled: one.enabled, supported: one.supported, contexts: one.action.contexts, command: display(one.action.command)
    })),
    'plugin.action.invoke'(params) {
      const action = runtime.findAction(Home.user(), params.text('plugin_id'), params.need('action_id'))
      const context = contextOf(app, about(params.text('selected_text')), 'api')
      return { action: runtime.PluginAction.qualifiedId(action), command: runtime.invoke(action, context), context }
    }
  }
}
