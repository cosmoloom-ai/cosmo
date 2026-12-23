import type { ITerminalOptions, ITheme } from '@xterm/xterm'
import type { TerminalSettings } from '../../../../core/term_settings'
import { builtinShared, NamedTheme } from '../../../../core/term_themes'
import { terminalColors } from '../../../../shared/theme'
import { currentTheme } from '../../../lib/theme'

const BRIGHT = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const NAMES = [...BRIGHT, ...BRIGHT.map((name) => `bright${name[0]!.toUpperCase()}${name.slice(1)}`)] as (keyof ITheme)[]
/** Text with less contrast than this against its ground is made readable: colours meant for the other kind of theme. */
const LEAST_CONTRAST = 2
const [MIN_FONT, MAX_FONT] = [6, 96]

/** Cosmo's own colours, with those of the chosen theme over them. */
export function themeOf({ theme: name, imported_themes }: TerminalSettings): ITheme {
  const { colors, dark } = currentTheme()
  const own: ITheme = {
    ...terminalColors(colors, dark), scrollbarSliderBackground: colors['line-strong'], scrollbarSliderHoverBackground: colors.fg4, scrollbarSliderActiveBackground: colors.fg4
  }
  const chosen = name && [...imported_themes, ...builtinShared()].find((theme) => theme.name === name)
  if (!chosen) return own
  const given: [keyof ITheme, string | undefined][] = [
    ['foreground', chosen.fg], ['background', chosen.bg], ['cursor', chosen.cursor], ['selectionBackground', chosen.selection], ...NAMES.map((key, i): [keyof ITheme, string | undefined] => [key, chosen.palette[i]])
  ]
  const named: ITheme = Object.fromEntries(given.flatMap(([key, color]) => {
    const read = color && NamedTheme.rgb(color)
    return read ? [[key, read]] : []
  }))
  return { ...own, ...named, cursorAccent: named.background ?? own.cursorAccent }
}

/** What the settings say about how terminals look and feel, as xterm takes it. */
export function optionsOf(settings: TerminalSettings, mac: boolean): ITerminalOptions {
  const { font_family, font_size, zoom, line_height, cursor_style, scrollback_lines, scroll_speed } = settings
  const bundled = getComputedStyle(document.documentElement).getPropertyValue('--mono')
  return {
    fontFamily: font_family ? `${JSON.stringify(font_family)}, ${bundled}` : bundled,
    fontSize: Math.min(Math.max(font_size * zoom, MIN_FONT), MAX_FONT), lineHeight: line_height, theme: themeOf(settings),
    // A program may choose the cursor's shape unless the user did.
    cursorStyle: cursor_style === 'default' ? 'block' : cursor_style, cursorInactiveStyle: 'outline',
    scrollback: scrollback_lines, scrollSensitivity: scroll_speed, minimumContrastRatio: LEAST_CONTRAST,
    allowProposedApi: true, drawBoldTextInBrightColors: false, rightClickSelectsWord: false, macOptionClickForcesSelection: mac, rescaleOverlappingGlyphs: true
  }
}
