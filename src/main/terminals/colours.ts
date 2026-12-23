import { nativeTheme } from 'electron'
import * as term from '../../core/term'
import * as term_settings from '../../core/term_settings'
import { NamedTheme } from '../../core/term_themes'
import { Theme } from '../../core/vt/theme'
import { type Look, palette, terminalColors } from '../../shared/theme'
import type { PrefsFile } from '../prefs_file'

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

/** The colours terminals are drawn in: Cosmo's own as the window has them, or the theme the user chose over them. */
export function terminalTheme(dark: boolean, look: Look): Theme {
  const colors = terminalColors(palette(dark, look), dark)
  const bright = NAMES.map((name) => `bright${name[0]!.toUpperCase()}${name.slice(1)}`)
  // The core knows plain colours only, not the see-through one of a selection.
  const own: Theme = {
    ...(dark ? Theme.dark() : Theme.light()), fg: colors.foreground!, bg: colors.background!, cursor: colors.cursor!, palette16: [...NAMES, ...bright].map((name) => colors[name]!)
  }
  const chosen = term_settings.chosenTheme()
  return chosen ? NamedTheme.over(chosen, own) : own
}

/** Programs that ask for the terminal's colours hear those on screen, now and after every change. */
export function followColours(prefs: PrefsFile): void {
  let known = ''
  const tell = (): void => {
    const theme = terminalTheme(nativeTheme.shouldUseDarkColors, prefs.get().look)
    const now = JSON.stringify(theme)
    if (now === known) return
    known = now
    term.setTheme(theme)
  }
  tell()
  nativeTheme.on('updated', tell)
  prefs.on('change', tell)
  term_settings.onChange(tell)
}
