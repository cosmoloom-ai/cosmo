/** Cosmo's colours: two palettes, twelve colour schemes and the user's own changes on top, as CSS variables. */

export interface Look {
  /** A scheme for dark mode and one for light mode, by name. */
  dark_theme: string | null
  light_theme: string | null
  /** `#rrggbb` for buttons, focus and selection. */
  accent: string | null
  /** Role → colour, applied last. */
  custom: Record<string, string>
}

const PLAIN: Look = { dark_theme: null, light_theme: null, accent: null, custom: {} }

interface Scheme {
  name: string
  dark: boolean
  /** The tint of the surfaces; its lightness is not used. */
  ground: string
  accent: string
  success: string
  warning: string
  danger: string
  info: string
}

const scheme = (name: string, dark: boolean, ground: string, [accent, success, warning, danger, info]: [string, string, string, string, string]): Scheme =>
  ({ name, dark, ground, accent, success, warning, danger, info })

export const SCHEMES: readonly Scheme[] = [
  scheme('midnight', true, '#1d2b4c', ['#76a2f4', '#5fc490', '#e6b45e', '#f07a80', '#6cc3de']),
  scheme('ember', true, '#3b2a21', ['#f09250', '#a3c46e', '#f0c466', '#e8655a', '#86b3c9']),
  scheme('moss', true, '#24372b', ['#80c890', '#95d06e', '#dcc274', '#e2806e', '#70b6c6']),
  scheme('plum', true, '#342640', ['#b790f0', '#7ccaa4', '#f0bb74', '#f07c9a', '#86abf0']),
  scheme('graphite', true, '#2b2d31', ['#f2c553', '#7fcf9c', '#f0aa5e', '#ff7f7f', '#8eb6e8']),
  scheme('harbor', true, '#1d3a41', ['#4fcac0', '#83d39a', '#e9bd6a', '#f08474', '#78b8f0']),
  scheme('paper', false, '#e9e4d9', ['#2d68cc', '#2c8549', '#a8640d', '#c3303a', '#1d7aa0']),
  scheme('glacier', false, '#d6e5f0', ['#1a6dba', '#23825a', '#a2600c', '#c02e3d', '#3a66c8']),
  scheme('meadow', false, '#dde8d4', ['#387f35', '#2f7f45', '#9c6410', '#bd3434', '#2a74a0']),
  scheme('blush', false, '#f1dce2', ['#b43a72', '#2f8150', '#a2620e', '#c22c38', '#3a6cc0']),
  scheme('sand', false, '#ebdfc7', ['#99581a', '#4a7f2a', '#9a6a0a', '#b83228', '#2f6e9a']),
  scheme('lilac', false, '#e3ddf0', ['#6447c2', '#2d8058', '#a0620e', '#c02f4a', '#2f6dc0'])
]

/** Accents offered in Settings; the first is Cosmo's own. */
export const ACCENTS = ['#ff6b2c', '#2f6fd0', '#7552e0', '#c43f8c', '#d8493f', '#c77412', '#3a8f3c'] as const

/** Lightness of the roles a scheme works out from its ground: surfaces step away from the frame, text the other way. */
const LADDER: Record<string, readonly [dark: number, light: number]> = {
  frame: [0.075, 0.93], sidebar: [0.092, 0.952], terminal: [0.1, 0.975], canvas: [0.118, 0.99], raised: [0.152, 0.962], hover: [0.168, 0.925],
  selected: [0.2, 0.895], border: [0.205, 0.872], border_strong: [0.3, 0.775], text_faint: [0.58, 0.44], text_muted: [0.75, 0.31], text: [0.92, 0.13]
}
const SEEDS = ['accent', 'success', 'warning', 'danger', 'info'] as const

/** The roles a scheme fills and the user may change one by one. */
export const ROLES = [
  'accent', 'canvas', 'frame', 'sidebar', 'raised', 'hover', 'selected', 'border', 'border_strong', 'text', 'text_muted', 'text_faint', 'terminal',
  'success', 'warning', 'danger', 'info'
] as const
export type Role = (typeof ROLES)[number]

/** `#rrggbb`, `rrggbb` or `rgb(r, g, b)` → `#rrggbb`. */
export function parseColor(text: string): string | null {
  const value = text.trim()
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(value)
  if (rgb) {
    const parts = rgb.slice(1).map(Number)
    return parts.every((n) => n <= 255) ? toHex(parts as [number, number, number]) : null
  }
  const hex = /^#?([0-9a-f]{6})$/i.exec(value)
  return hex ? `#${hex[1]!.toLowerCase()}` : null
}

type Rgb = [number, number, number]
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
const toHex = (rgb: Rgb): string => `#${rgb.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('')}`

/** `#rrggbb` at an alpha. */
export const alpha = (hex: string, a: number): string => `rgb(${toRgb(hex).join(' ')} / ${a})`

function toHsl(hex: string): [h: number, s: number, l: number] {
  const [r, g, b] = toRgb(hex).map((n) => n / 255) as Rgb
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (!d) return [0, 0, l]
  const s = d / (l > 0.5 ? 2 - max - min : max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}

function fromHsl(h: number, s: number, l: number): string {
  const channel = (n: number): number => {
    const k = (n + h * 12) % 12
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }
  return toHex([channel(0), channel(8), channel(4)])
}

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((n) => {
    const c = n / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The colour of one role in a scheme. */
export function schemeColor(s: Scheme, role: Role): string {
  if ((SEEDS as readonly string[]).includes(role)) return s[role as (typeof SEEDS)[number]]
  const [h, sat] = toHsl(s.ground)
  // Text carries only a trace of the tint; light surfaces keep more of it than dark ones, which turn muddy.
  const saturation = role.startsWith('text') ? Math.min(sat * 0.3, 0.12) : s.dark ? Math.min(sat * 0.6, 0.32) : Math.min(sat, 0.4)
  return fromHsl(h, saturation, LADDER[role]![s.dark ? 0 : 1])
}

const LIGHT = {
  backdrop: '#f0f1f4', sheet: '#ffffff', 'sheet-line': '#e3e5ea', lift: '#ffffff', card: '#ffffff', 'card-line': '#e3e6eb', bubble: '#f2f3f6', 'term-bg': '#fafbfc',
  side: '#f0f1f4', sunk: '#f6f7f9', raised: '#ffffff', hover: alpha('#14171e', 0.045), active: alpha('#14171e', 0.08), sel: alpha('#14171e', 0.075), scrim: alpha('#14171e', 0.32),
  line: '#e8eaee', 'line-strong': '#d2d6dd', fg: '#14161b', fg2: '#4a4f5a', fg3: '#696f7b', fg4: '#a2a8b3',
  accent: '#cc4206', 'accent-hover': '#b23703', 'accent-fg': '#ffffff', 'accent-text': '#b53a04', 'accent-soft': alpha('#e2500f', 0.09), focus: alpha('#e2500f', 0.32),
  run: '#3a62e0', 'run-track': alpha('#3a62e0', 0.18), wait: '#dd4f0e', 'wait-text': '#b53a04', 'wait-soft': alpha('#e2500f', 0.09), done: '#1f8a56', idle: '#9aa1ad',
  err: '#c92f3b', 'err-soft': alpha('#c92f3b', 0.08), 'count-bg': '#cc4206', 'count-fg': '#ffffff',
  add: '#19794a', 'add-bg': '#e9f7ef', 'add-bg-strong': '#c8ecd7', del: '#c92f3b', 'del-bg': '#fdeef0', 'del-bg-strong': '#f8d0d5',
  't-fg': '#1b1e24', 't-dim': '#6a707c', 't-green': '#19794a', 't-red': '#c92f3b', 't-orange': '#a8500f', 't-blue': '#2459d6', 't-teal': '#0b7a78', 't-violet': '#7546c9',
  lane0: '#3a62e0', lane1: '#8a55d7', lane2: '#0f8b8d', lane3: '#c2457a', 'seg-on': '#ffffff', 'seg-ring': '#d2d6dd'
}
export type Token = keyof typeof LIGHT
export type Palette = Record<Token, string>

const DARK: Palette = {
  backdrop: '#0c0d11', sheet: '#15171c', 'sheet-line': '#23262d', lift: '#20232a', card: '#1b1e24', 'card-line': '#2a2e37', bubble: '#22252d', 'term-bg': '#0f1115',
  side: '#0c0d11', sunk: '#101216', raised: '#1e2128', hover: alpha('#ffffff', 0.05), active: alpha('#ffffff', 0.09), sel: alpha('#ffffff', 0.085), scrim: alpha('#050608', 0.6),
  line: '#23262d', 'line-strong': '#373c47', fg: '#eef0f4', fg2: '#b1b6c1', fg3: '#868c99', fg4: '#575d6a',
  accent: '#ff6b2c', 'accent-hover': '#ff834f', 'accent-fg': '#1c0d04', 'accent-text': '#ff915f', 'accent-soft': alpha('#ff6b2c', 0.13), focus: alpha('#ff6b2c', 0.42),
  run: '#7ea1ff', 'run-track': alpha('#7ea1ff', 0.2), wait: '#ff7538', 'wait-text': '#ff9767', 'wait-soft': alpha('#ff6b2c', 0.13), done: '#4bc48b', idle: '#6a7180',
  err: '#ff7070', 'err-soft': alpha('#ff7070', 0.12), 'count-bg': '#ff6b2c', 'count-fg': '#1c0d04',
  add: '#5ccb95', 'add-bg': alpha('#4bc48b', 0.1), 'add-bg-strong': alpha('#4bc48b', 0.24), del: '#ff8080', 'del-bg': alpha('#ff7070', 0.09), 'del-bg-strong': alpha('#ff7070', 0.24),
  't-fg': '#d8dce4', 't-dim': '#7f8693', 't-green': '#74cf9f', 't-red': '#ff8585', 't-orange': '#f0a878', 't-blue': '#86aaff', 't-teal': '#5fcac6', 't-violet': '#bfa2f7',
  lane0: '#7ea1ff', lane1: '#b794f6', lane2: '#4cc3c0', lane3: '#ee88b4', 'seg-on': '#2a2e37', 'seg-ring': '#373c47'
}

/** The tokens that show each role as it is; tints and washes are worked out in `palette`. */
const ROLE_TOKENS: Record<Exclude<Role, 'accent'>, readonly Token[]> = {
  frame: ['backdrop', 'side'], sidebar: ['side'], canvas: ['sheet', 'card', 'lift', 'seg-on'], raised: ['raised', 'sunk', 'bubble'], hover: ['hover'], selected: ['active', 'sel'],
  border: ['line', 'card-line', 'sheet-line'], border_strong: ['line-strong', 'fg4'], text: ['fg', 't-fg'], text_muted: ['fg2'], text_faint: ['fg3', 't-dim', 'idle'], terminal: ['term-bg'],
  success: ['done', 'add', 't-green'], warning: ['wait', 'wait-text', 't-orange'], danger: ['err', 'del', 't-red'], info: ['t-blue', 'run']
}

function accentTokens(accent: string, dark: boolean): Partial<Palette> {
  const [h, s, l] = toHsl(accent)
  return {
    accent, 'accent-text': accent, 'accent-hover': fromHsl(h, s, Math.min(1, Math.max(0, l + (dark ? 0.07 : -0.07)))),
    'accent-fg': luminance(accent) > 0.36 ? '#10161a' : '#ffffff', 'accent-soft': alpha(accent, dark ? 0.16 : 0.11),
    focus: alpha(accent, 0.3), 'seg-ring': alpha(accent, 0.35)
  }
}

/** The palette of a mode with the user's look on top: the scheme, then the accent, then single roles. */
export function palette(dark: boolean, look: Look = PLAIN): Palette {
  const roles = new Map<Role, string>()
  const chosen = dark ? look.dark_theme : look.light_theme
  const base = SCHEMES.find((s) => s.name === chosen && s.dark === dark)
  if (base) for (const role of ROLES) roles.set(role, schemeColor(base, role))
  const accent = look.accent && parseColor(look.accent)
  if (accent) roles.set('accent', accent)
  for (const role of ROLES) {
    const color = look.custom[role] && parseColor(look.custom[role])
    if (color) roles.set(role, color)
  }

  const out: Palette = { ...(dark ? DARK : LIGHT) }
  const accentColor = roles.get('accent')
  if (accentColor) Object.assign(out, accentTokens(accentColor, dark))
  for (const [role, tokens] of Object.entries(ROLE_TOKENS)) {
    const color = roles.get(role as Role)
    if (color) for (const token of tokens) out[token] = color
  }
  const [wash, strong] = dark ? [0.14, 0.26] : [0.1, 0.2]
  const [success, warning, danger, info] = [roles.get('success'), roles.get('warning'), roles.get('danger'), roles.get('info')]
  if (success) Object.assign(out, { 'add-bg': alpha(success, wash), 'add-bg-strong': alpha(success, strong) })
  if (info) out['run-track'] = alpha(info, 0.2)
  if (warning) out['wait-soft'] = alpha(warning, wash)
  if (danger) Object.assign(out, { 'err-soft': alpha(danger, wash * 0.8), 'del-bg': alpha(danger, wash), 'del-bg-strong': alpha(danger, strong) })
  return out
}

/** A terminal's sixteen colours and its ground, from the palette (what programs print in). */
export function terminalColors(p: Palette, dark: boolean): Record<string, string> {
  return {
    background: p['term-bg'], foreground: p['t-fg'], cursor: p.accent, cursorAccent: p['term-bg'], selectionBackground: p.focus,
    black: dark ? '#2b2f34' : '#1d2125', red: p['t-red'], green: p['t-green'], yellow: p['t-orange'], blue: p['t-blue'], magenta: p['t-violet'], cyan: p['t-teal'], white: dark ? '#c9ced4' : '#8b939b',
    brightBlack: p['t-dim'], brightRed: p['t-red'], brightGreen: p['t-green'], brightYellow: p['wait-text'], brightBlue: p['t-blue'], brightMagenta: p['t-violet'], brightCyan: p['t-teal'], brightWhite: p.fg
  }
}
