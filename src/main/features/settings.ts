import fs from 'node:fs/promises'
import path from 'node:path'
import { app as electron, BrowserWindow, dialog, shell } from 'electron'
import * as cli_path from '../../core/cli_path'
import { AppConfig } from '../../core/config'
import * as doctor from '../../core/doctor'
import * as home from '../../core/home'
import { RunState } from '../../core/orchestrator'
import { AgentKind, detect } from '../../core/providers'
import { resource, resourcesDir } from '../../core/resources_dir'
import { logPath } from '../../core/store'
import { VERSION } from '../../core/version'
import { list as worktrees } from '../../core/worktrees'
import { type About, APP_SETTINGS, type AppSettings, type Guide, type OwnFolder, type Running, SOUND_TYPES, type SoundKind } from '../../shared/settings'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

const NOTICES = 'licenses/THIRD_PARTY_NOTICES.md'

/** The app's own settings, and what the pages about them need to know of this computer. */
export const settingsFeature = (app: App) => {
  const shown = (): AppSettings => {
    const config = app.settings.get()
    return Object.fromEntries(APP_SETTINGS.map((key) => [key, config[key]])) as unknown as AppSettings
  }
  const folders = (): Record<OwnFolder, string> => ({ settings: AppConfig.dir(), log: logPath(), worktrees: AppConfig.worktreeBase(app.settings.get()) })
  const pick = async (title: string, types: readonly string[] | null): Promise<string | null> => {
    const chosen = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, {
      title, properties: types ? ['openFile'] : ['openDirectory', 'createDirectory'], filters: types ? [{ name: title, extensions: [...types] }] : []
    })
    return chosen.filePaths[0] ?? null
  }
  const live = () => app.sessions.all().flatMap(({ orchestrator }) => orchestrator.runs().filter((run) => RunState.isLive(run.state)).map((run) => ({ orchestrator, id: run.id })))

  return {
    call: {
      /** Answers with all of them as they are then. */
      set(change: Partial<AppSettings>): AppSettings {
        app.settings.update((config) => {
          for (const key of APP_SETTINGS) if (change[key] !== undefined) Object.assign(config, { [key]: change[key] })
        })
        return shown()
      },
      /** Lets the user choose a folder; null when they choose none. */
      chooseFolder: (): Promise<string | null> => pick(text('settings.choose_folder'), null),
      reveal(folder: OwnFolder): void {
        const at = folders()[folder]
        if (folder === 'log') shell.showItemInFolder(at)
        else void fs.mkdir(at, { recursive: true }).then(() => shell.openPath(at))
      },
      /** Ends every agent of every open workspace. */
      stopAgents(): void {
        for (const { orchestrator, id } of live()) orchestrator.stop(id)
      },
      doctor: (root: string | null): Promise<doctor.Check[]> => doctor.run(root, app.settings.get()),
      cli: (): Promise<cli_path.State> => cli_path.state(),
      /** Puts the `cosmo` command on the user's PATH; returns where it is. */
      registerCli: (): Promise<string> => cli_path.register(),
      async guide(root: string | null): Promise<Guide> {
        const [agents, cli, places] = await Promise.all([detect.installedAgents(app.settings.get()), cli_path.state(), root ? worktrees(root).catch(() => []) : []])
        return {
          agent: agents.length > 0, workspace: root !== null, worktree: places.some((place) => !place.is_main), cli: cli.kind === 'registered',
          session: app.sessions.all().some(({ orchestrator }) => orchestrator.runs().length > 0)
        }
      },
      /** The agents on this computer, by the name their settings have and the one to show. */
      installedAgents: async (): Promise<{ kind: AgentKind; label: string }[]> => {
        const there = new Set(await detect.installedAgents(app.settings.get()))
        return detect.listed().filter((kind) => there.has(kind)).map((kind) => ({ kind, label: AgentKind.label(kind) }))
      },

      /** Lets the user choose a sound; null when they choose none. */
      async chooseSound(): Promise<string | null> {
        const file = await pick(text('notify.choose_sound'), SOUND_TYPES)
        if (file && !SOUND_TYPES.some((type) => path.extname(file).toLowerCase() === `.${type}`)) throw new Error(text('notify.bad_sound'))
        return file
      },
      /** The sound that is set, as the bytes of its file. */
      sound(kind: SoundKind): Promise<Uint8Array> {
        const { sound_done, sound_request } = app.prefs.get().notices
        const own = kind === 'done' ? sound_done : sound_request
        return fs.readFile(own ? path.resolve(AppConfig.dir(), own) : resource(`assets/sounds/${kind}.wav`))
      },

      about(): About {
        const { electron: shellVersion, chrome, node } = process.versions
        return { version: VERSION, engines: `Electron ${shellVersion} · Chromium ${chrome} · Node ${node}` }
      },
      /** The licences of what Cosmo is made with (Markdown). */
      notices: (): Promise<string> => fs.readFile(electron.isPackaged ? path.join(process.resourcesPath, NOTICES) : path.join(resourcesDir(), '../build', NOTICES), 'utf8')
    },
    live: {
      app: snapshot<'all', AppSettings>(shown, (_key, changed) => app.settings.on('change', changed)),
      /** Cosmo's own folders, as the user would write them. */
      folders: snapshot<'all', Record<OwnFolder, string>>(() => {
        const { settings, log, worktrees: trees } = folders()
        return { settings: home.short(settings), log: home.short(log), worktrees: home.short(trees) }
      }, (_key, changed) => app.settings.on('change', changed)),
      running: snapshot<'all', Running>(() => ({ agents: live().length }), (_key, changed) => app.sessions.on('change', changed))
    }
  }
}
