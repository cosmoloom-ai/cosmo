import { type Look, type Palette, palette, type Token } from '../../shared/theme'

export interface ThemeChoice {
  mode: 'light' | 'dark' | 'system'
  look: Look
  /** Transitions, as the user chose. */
  motion: boolean
}

export interface Theme {
  dark: boolean
  colors: Palette
}

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const systemStill = window.matchMedia('(prefers-reduced-motion: reduce)')
const listeners = new Set<() => void>()
let choice: ThemeChoice = { mode: 'system', look: { dark_theme: null, light_theme: null, accent: null, custom: {} }, motion: false }
let theme: Theme = paint()

function paint(): Theme {
  const dark = choice.mode === 'system' ? systemDark.matches : choice.mode === 'dark'
  const colors = palette(dark, choice.look)
  const root = document.documentElement
  root.dataset.mode = dark ? 'dark' : 'light'
  root.dataset.motion = choice.motion && !systemStill.matches ? 'on' : 'off'
  for (const token of Object.keys(colors) as Token[]) root.style.setProperty(`--${token}`, colors[token])
  return { dark, colors }
}

function apply(): void {
  theme = paint()
  for (const listener of listeners) listener()
}
systemDark.addEventListener('change', apply)
systemStill.addEventListener('change', apply)

export function setTheme(next: ThemeChoice): void {
  choice = next
  apply()
}

/** The colours on screen, for what is painted without CSS (terminals, canvases). Views use the CSS variables. */
export const currentTheme = (): Theme => theme
export function onTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
