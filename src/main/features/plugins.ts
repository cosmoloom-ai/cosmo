import { BrowserWindow, dialog } from 'electron'
import * as runtime from '../../core/plugin_runtime'
import { Home } from '../../core/user_plugins'
import type { PluginAbout, PluginFrom, PluginList } from '../../shared/plugins'
import type { TerminalKey } from '../../shared/terminals'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { contextOf, offers, openPane } from '../plugin_commands'
import { Plugins } from '../plugins'
import { text } from '../text'

/** Skills and plugins. `root` is null where no project is open. */
export const pluginsFeature = (app: App) => {
  const { plugins, workspaces } = app
  return {
    call: {
      offers,
      /** Starts an action; what it says is in the plugin's log. */
      invoke: (id: string, about: PluginAbout, source: 'palette' | 'menu'): void => void runtime.invoke(runtime.findAction(Home.user(), null, id), contextOf(app, about, source)),
      /** Opens a plugin's terminal; its key. */
      openPane(plugin: string, entrypoint: string, about: PluginAbout): TerminalKey {
        const { root, id } = openPane(app, plugin, entrypoint, null, about)
        return { root, id }
      },
      skill: (root: string | null, plugin: { id: string; from: PluginFrom } | null, name: string) => plugins.skill(root, plugin, name),
      setOn: (here: string | null, plugin: { id: string; from: PluginFrom }, on: boolean) => plugins.setOn(here, plugin, on),
      setSkillOn: (here: string | null, name: string, on: boolean) => plugins.setSkillOn(here, name, on),
      setAllOn: (on: boolean) => plugins.setAllOn(on),
      /** Returns the name it got: it is a folder's name, too. */
      saveSkill: (root: string, name: string, description: string, body: string) => plugins.saveSkill(root, name, description, body),
      deleteSkill: (root: string, name: string) => plugins.deleteSkill(root, name),
      create: (root: string, name: string) => plugins.create(root, name),
      async chooseFolder(): Promise<string | null> {
        const { filePaths: [folder] } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { title: text('plugins.preview_link'), properties: ['openDirectory'] })
        return folder ?? null
      },
      prepare: (from: string) => plugins.prepare(from),
      prepareUpdate: (id: string) => plugins.prepareUpdate(id),
      install: (id: number) => plugins.install(id),
      cancel: (id: number) => plugins.cancel(id),
      remove: (id: string) => plugins.remove(id),
      updateCatalog: () => plugins.updateCatalog(),
      resetCatalog: () => plugins.resetCatalog(),
      plan: (root: string | null) => plugins.plan(root),
      apply: (id: number, replace: string[]) => plugins.apply(id, replace),
      uninstallEverywhere: () => plugins.uninstallEverywhere()
    },
    live: {
      /** By project; `''` without one. */
      list: snapshot<string, PluginList>((root) => plugins.list(root || null), (root, changed) => {
        const stops = [plugins.on('change', changed), workspaces.find(root)?.ws.events.on('change', ({ domain, ids }) => {
          if (domain === 'design' && Plugins.concerns(ids)) changed()
        })]
        return () => stops.forEach((stop) => stop?.())
      }),
      /** Whether Cosmo's skills are where every project's agents find them, and how many places have an older one. */
      everywhere: snapshot<'all', { installed: boolean; updates: number }>(() => plugins.everywhere(), (_key, changed) => plugins.on('change', changed))
    }
  }
}
