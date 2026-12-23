import { app as electron, BrowserWindow, dialog } from 'electron'
import { isElevated, relaunchElevated, shellChoices } from '../../core/shells'
import * as term_settings from '../../core/term_settings'
import type { QuickCommand, ShellChoice, TerminalSettings } from '../../core/term_settings'
import { builtinShared, type NamedTheme } from '../../core/term_themes'
import { importGhostty, importWarp, readWarp } from '../../core/term_themes/import'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** Another terminal's themes: how many came in, and the one that is now in use. */
export interface Imported {
  themes: number
  chosen: string | null
}

/** What there is to choose from on this computer. */
export interface TerminalChoices {
  shells: { shell: ShellChoice; available: boolean }[]
  themes: readonly NamedTheme[]
  /** The most terminals at once when the user names no number. */
  automatic_limit: number
  /** Windows: whether Cosmo runs as administrator; null: it cannot be told. */
  elevated: boolean | null
}

/** Imported themes join the list; one takes the place of an older one of its name. */
function addThemes(settings: TerminalSettings, themes: readonly NamedTheme[]): void {
  const names = new Set(themes.map((theme) => theme.name))
  settings.imported_themes = [...settings.imported_themes.filter((theme) => !names.has(theme.name)), ...themes]
}

const CURSORS = ['block', 'bar', 'underline'] as const

/** The settings of the terminals (`terminal.json`), and the commands a workspace keeps for them. */
export const terminalSettingsFeature = (app: App) => {
  const cosmoDir = (root: string): string => app.workspaces.get(root).ws.store.root()
  return {
    call: {
      set: (change: Partial<TerminalSettings>): void => term_settings.set((settings) => void Object.assign(settings, change)),
      async choices(): Promise<TerminalChoices> {
        const [shells, elevated] = await Promise.all([shellChoices(), isElevated()])
        return {
          shells: shells.map(([shell, available]) => ({ shell, available })), themes: builtinShared(), elevated,
          automatic_limit: term_settings.TerminalSettings.terminalLimit({ ...term_settings.get(), max_terminals: 0 })
        }
      },
      /** The colours, font and cursor of the user's Ghostty; null when there is none. */
      async importGhostty(): Promise<Imported | null> {
        const found = await importGhostty()
        if (!found) return null
        const { theme, font_family, font_size, cursor_style } = found
        term_settings.set((settings) => {
          if (theme) {
            addThemes(settings, [theme])
            settings.theme = theme.name
          }
          if (font_family) settings.font_family = font_family
          if (font_size) settings.font_size = font_size
          settings.cursor_style = CURSORS.find((cursor) => cursor === cursor_style) ?? settings.cursor_style
        })
        return { themes: theme ? 1 : 0, chosen: theme?.name ?? null }
      },
      /** Every theme in Warp's folders. */
      async importWarp(): Promise<Imported | null> {
        const themes = await importWarp()
        if (!themes.length) return null
        term_settings.set((settings) => addThemes(settings, themes))
        return { themes: themes.length, chosen: null }
      },
      /** Theme files (YAML) the user chooses; null when none of them is one. */
      async importFiles(): Promise<Imported | null> {
        const { filePaths } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, {
          title: text('tset.import_yaml'), properties: ['openFile', 'multiSelections'], filters: [{ name: 'YAML', extensions: ['yaml', 'yml'] }]
        })
        if (!filePaths.length) return { themes: 0, chosen: null }
        const themes = (await Promise.all(filePaths.map(readWarp))).filter((theme) => theme !== null)
        if (!themes.length) return null
        term_settings.set((settings) => {
          addThemes(settings, themes)
          settings.theme = themes[0]!.name
        })
        return { themes: themes.length, chosen: themes[0]!.name }
      },
      removeTheme: (name: string): void => term_settings.set((settings) => {
        settings.imported_themes = settings.imported_themes.filter((theme) => theme.name !== name)
        if (settings.theme === name) settings.theme = ''
      }),
      projectCommands: (root: string): QuickCommand[] => term_settings.projectCommands(cosmoDir(root)),
      saveProjectCommands: (root: string, commands: QuickCommand[]): void => term_settings.saveProjectCommands(cosmoDir(root), commands),
      /** Windows: starts Cosmo again as administrator, in place of this one. */
      async restartElevated(): Promise<void> {
        await relaunchElevated()
        electron.quit()
      }
    },
    live: {
      all: snapshot<'all', Readonly<TerminalSettings>>(() => term_settings.get(), (_key, changed) => term_settings.onChange(changed))
    }
  }
}
