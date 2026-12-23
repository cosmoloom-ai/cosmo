import { fields, str, strs } from './util/fields'
import type { Rgb, Theme } from './vt/theme'

/** A terminal colour theme: Cosmo's own, or one imported from Ghostty or Warp (`term_themes/import.ts`). An empty colour is the app's. */
export interface NamedTheme {
  name: string
  fg: string
  bg: string
  cursor: string
  selection: string
  /** The 16 ANSI colours. */
  palette: string[]
}

export const NamedTheme = {
  from(raw: unknown): NamedTheme {
    const { name, fg, bg, cursor, selection, palette } = fields(raw)
    return { name: str(name, ''), fg: str(fg, ''), bg: str(bg, ''), cursor: str(cursor, ''), selection: str(selection, ''), palette: strs(palette) }
  },

  /** `#rrggbb`, from `rrggbb`, `#rgb` or `#rrggbb`; null when it is no colour. */
  rgb(color: string): Rgb | null {
    const hex = color.trim().replace(/^#/, '').toLowerCase()
    if (/^[\da-f]{3}$/.test(hex)) return `#${[...hex].map((c) => c + c).join('')}`
    return /^[\da-f]{6}$/.test(hex) ? `#${hex}` : null
  },

  /** Light text on a dark background. */
  isDark(theme: NamedTheme): boolean {
    const bg = NamedTheme.rgb(theme.bg)
    if (!bg) return true
    const [r, g, b] = channels(bg)
    return r * 0.299 + g * 0.587 + b * 0.114 < 128
  },

  /** `theme` over the app's colours. */
  over(theme: NamedTheme, app: Theme): Theme {
    const [bg, fg] = [NamedTheme.rgb(theme.bg) ?? app.bg, NamedTheme.rgb(theme.fg) ?? app.fg]
    const [back, front] = [channels(bg), channels(fg)]
    const between = back.map((v, i) => Math.floor((v * 3 + front[i]!) / 4).toString(16).padStart(2, '0')).join('')
    return {
      ...app,
      fg,
      bg,
      cursor: NamedTheme.rgb(theme.cursor) ?? app.cursor,
      selection_bg: NamedTheme.rgb(theme.selection) ?? `#${between}`,
      palette16: app.palette16.map((color, i) => NamedTheme.rgb(theme.palette[i] ?? '') ?? color)
    }
  }
}

const channels = (color: Rgb): [number, number, number] => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)) as [number, number, number]

/** Name, text, background, cursor, selection and the 16 ANSI colours, as in Ghostty's theme files of the same names. */
const BUILTIN = `
Catppuccin Mocha | cdd6f4 1e1e2e f5e0dc 585b70 | 45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 a6adc8
Catppuccin Latte | 4c4f69 eff1f5 dc8a78 acb0be | 5c5f77 d20f39 40a02b df8e1d 1e66f5 ea76cb 179299 acb0be 6c6f85 d20f39 40a02b df8e1d 1e66f5 ea76cb 179299 bcc0cc
Dracula          | f8f8f2 282a36 f8f8f2 44475a | 21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff
Gruvbox Dark     | ebdbb2 282828 ebdbb2 665c54 | 282828 cc241d 98971a d79921 458588 b16286 689d6a a89984 928374 fb4934 b8bb26 fabd2f 83a598 d3869b 8ec07c ebdbb2
Nord             | d8dee9 2e3440 eceff4 434c5e | 3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 4c566a bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4
One Dark         | abb2bf 282c34 528bff 3e4451 | 282c34 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 abb2bf 5c6370 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 ffffff
Solarized Dark   | 839496 002b36 93a1a1 073642 | 073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 002b36 cb4b16 586e75 657b83 839496 6c71c4 93a1a1 fdf6e3
Solarized Light  | 657b83 fdf6e3 586e75 eee8d5 | 073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 002b36 cb4b16 586e75 657b83 839496 6c71c4 93a1a1 fdf6e3
Tokyo Night      | c0caf5 1a1b26 c0caf5 283457 | 15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 414868 f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff c0caf5
`

const builtin: readonly NamedTheme[] = BUILTIN.trim().split('\n').map((line) => {
  const [name, colors, palette] = line.split('|').map((part) => part.trim()) as [string, string, string]
  const [fg, bg, cursor, selection] = colors.split(' ').map((c) => `#${c}`) as [string, string, string, string]
  return { name, fg, bg, cursor, selection, palette: palette.split(' ').map((c) => `#${c}`) }
})

/** The themes Cosmo comes with. */
export const builtinShared = (): readonly NamedTheme[] => builtin
