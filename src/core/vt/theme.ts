/** A colour as `#rrggbb`. */
export type Rgb = string

/** The terminal's colours. The app passes one that matches its own theme. */
export interface Theme {
  fg: Rgb
  bg: Rgb
  cursor: Rgb
  selection_bg: Rgb
  palette16: Rgb[]
  /** Text with less contrast than this against its background is made readable by the window; 1 turns that off. */
  minimum_contrast: number
}

/**
 * Text below this contrast is treated as vanishing. The app's own palettes stay above it (their dimmest colours are near
 * 3:1), and so do deliberately muted greys; colours meant for the opposite theme (white on a light terminal) fall below.
 */
const MINIMUM_CONTRAST = 2

const palette = (hex: string): Rgb[] => hex.split(' ').map((c) => `#${c.toLowerCase()}`)

const DARK: Theme = {
  fg: '#d8dee4',
  bg: '#16181d',
  cursor: '#3fb8af',
  selection_bg: '#264f78',
  palette16: palette(
    '1E1E1E E5534B 57AB5A C69026 539BF5 B083F0 39C5CF D0D7DE 636E7B FF7B72 7EE787 E3B341 79C0FF D2A8FF 56D4DD FFFFFF'
  ),
  minimum_contrast: MINIMUM_CONTRAST
}

const LIGHT: Theme = {
  fg: '#1f2328',
  bg: '#fafaf7',
  cursor: '#0f8a82',
  selection_bg: '#b6d7f5',
  palette16: palette(
    '24292F CF222E 116329 7D4E00 0969DA 8250DF 1B7C83 6E7781 57606A A40E26 1A7F37 633C01 218BFF A475F9 3192AA 8C959F'
  ),
  minimum_contrast: MINIMUM_CONTRAST
}

export const Theme = {
  dark: (): Theme => structuredClone(DARK),
  light: (): Theme => structuredClone(LIGHT),
  /** A dark background: what programs ask with OSC 11, `CSI ? 996 n` or COLORFGBG. */
  isDark: (theme: Theme): boolean => contrast(theme.bg, '#ffffff') > contrast(theme.bg, '#000000'),
  /** The `COLORFGBG` programs read when they start: white on black, or black on white. */
  colorfgbg: (theme: Theme): string => (Theme.isDark(theme) ? '15;0' : '0;15')
}

/** Red, green and blue (0 to 255) of a colour. */
export function channels(color: Rgb): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/** Relative luminance (WCAG 2): 0 for black to 1 for white. */
function luminance(color: Rgb): number {
  const [r, g, b] = channels(color).map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio of two colours: 1 (none) to 21 (black on white). */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

const STEPS = [0, 95, 135, 175, 215, 255]

/** Colour `index` of the 256: the theme's first 16, then the usual 6×6×6 cube and the greys. */
export function paletteColor(theme: Theme, index: number): Rgb {
  if (index < 16) return theme.palette16[index] ?? DARK.palette16[index]!
  const grey = 8 + (index - 232) * 10
  const at = index - 16
  const rgb = index >= 232 ? [grey, grey, grey] : [STEPS[Math.floor(at / 36)]!, STEPS[Math.floor(at / 6) % 6]!, STEPS[at % 6]!]
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

let current = Theme.dark()

/** Set the theme new terminals start in, so that a program's first colour query is answered right. */
export function setAppTheme(theme: Theme): void {
  current = theme
}

/** The theme new terminals start in; dark until the app sets one. */
export const appTheme = (): Theme => current
