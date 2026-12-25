import type { Ink } from '../../../../core/diagrams/scene/types'
import { SERIES_COLORS, type Palette } from '../../../../core/diagrams/svg'
import { luminance } from '../../../../shared/theme'
import type { Theme } from '../../../lib/theme'

/** The colours a drawing is painted in. */
export interface Look {
  colors: Readonly<Record<Ink, string>>
  dark: boolean
}

const EDGE = { light: '#7f858f', dark: '#8b919d' }

/** The theme on screen in the inks of the drawings. */
export const lookOf = ({ dark, colors: c }: Theme): Look => ({
  dark,
  colors: {
    fg: c.fg, fg2: c.fg2, fg3: c.fg3, fg4: c.fg4, bg: c.sheet, card: c.card, sunk: c.sunk, line: c.line, line_strong: c['line-strong'], accent: c.accent, accent_text: c['accent-text'],
    ok: c.done, warn: c['t-orange'], danger: c.err, blue: c['t-blue'], orange: c['t-orange'], violet: c['t-violet'], rose: c.lane3, edge: dark ? EDGE.dark : EDGE.light, note: dark ? '#e0b354' : '#c98f12',
    ...SERIES_COLORS[dark ? 'dark' : 'light']
  }
})

/** The same for a file. */
export const paletteOf = ({ colors, dark }: Look): Palette => ({ colors, dark, background: colors.bg })

/** A logo in its brand's colour, or in the text's where that would not be seen (a black mark in the dark). */
export function logoColor(brand: string, { colors, dark }: Look): string {
  const l = luminance(brand)
  return (dark ? l < 0.06 : l > 0.6) ? colors.fg : brand
}
