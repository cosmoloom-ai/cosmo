import fs from 'node:fs'
import path from 'node:path'
import * as home from './home'
import { between, SharedSettings } from './shared_settings'
import { logWarn, readJson, writeJson } from './store'
import { builtinShared, NamedTheme } from './term_themes'
import { bool, fields, list, oneOf, str, strs } from './util/fields'
import { reason } from './util/paths'

/** The terminals' settings (Settings › Terminal), kept in `terminal.json` in Cosmo's settings folder. */

/** The cursor's look: the program's choice (`default`) or always one shape. */
export type CursorStyle = 'default' | 'block' | 'bar' | 'underline'
/** Which shell a new terminal runs; `system`: the user's own. `custom`: `custom_shell` with `shell_args`. */
export type ShellChoice = 'system' | 'power_shell' | 'cmd' | 'wsl' | 'custom'
/** Login shells; `auto`: on macOS only. */
export type ShellMode = 'auto' | 'login' | 'non_login'
/**
 * Where a new terminal starts; `follow`: in the focused terminal's folder for a split, else in the workspace (or the
 * worktree it was opened for). `path`: in `cwd_path`.
 */
export type NewCwd = 'follow' | 'home' | 'workspace' | 'path'

const CURSORS: CursorStyle[] = ['default', 'block', 'bar', 'underline']
const SHELLS: ShellChoice[] = ['system', 'power_shell', 'cmd', 'wsl', 'custom']
const MODES: ShellMode[] = ['auto', 'login', 'non_login']
const FOLDERS: NewCwd[] = ['follow', 'home', 'workspace', 'path']

/** A saved command: run in a new terminal, or typed into the current one. */
export interface QuickCommand {
  label: string
  command: string
  /** Press Enter after typing it. */
  enter: boolean
}

export interface TerminalSettings {
  /** Empty: the bundled JetBrains Mono. */
  font_family: string
  font_size: number
  /** Cell height multiplier. */
  line_height: number
  cursor_style: CursorStyle
  copy_on_select: boolean
  /** The "Copied" notice after a copy. */
  copied_toast: boolean
  /** Programs may set the clipboard (OSC 52 writes; reads are never answered). */
  clipboard_write: boolean
  /** Programs may show images; off, new terminals do not say that they can. */
  inline_images: boolean
  scrollback_lines: number
  /** Wheel and trackpad multiplier. */
  scroll_speed: number
  /** macOS: Option is Alt (Meta) instead of typing characters (á, €). */
  option_as_alt: boolean
  /** Unfocused panes of a split are faded. */
  pane_veil: boolean
  /** A plain click on a link offers Open and Copy link; Ctrl/Cmd+click always opens it. */
  link_actions: boolean
  /** Right-clicks go to a program that tracks the mouse instead of the menu. */
  right_click_to_programs: boolean
  shell: ShellChoice
  custom_shell: string
  /** Arguments of the custom shell. */
  shell_args: string[]
  shell_mode: ShellMode
  new_cwd: NewCwd
  cwd_path: string
  /** Most terminals running at once on this computer (0: automatic). */
  max_terminals: number
  /** The floating terminal's folder. */
  floating_cwd: string
  /** The colour theme by name; empty: Cosmo's own (follows the app). */
  theme: string
  /** Themes imported from Ghostty or Warp. */
  imported_themes: NamedTheme[]
  quick_commands: QuickCommand[]
  /** Terminal text zoom (Ctrl/Cmd + `+` / `-` / `0`). */
  zoom: number
}

export const MIN_FONT = 6
export const MAX_FONT = 48
const AUTOMATIC_LIMIT = 256

const QuickCommand = {
  from(raw: unknown): QuickCommand {
    const { label, command, enter } = fields(raw)
    return { label: str(label, ''), command: str(command, ''), enter: bool(enter, false) }
  }
}

const text = (raw: unknown): string => str(raw)
const flag = (raw: unknown): boolean => bool(raw)
const whole = (low: number, high: number) => (raw: unknown) => Math.round(between(low, high)(raw))

const settings = new SharedSettings<TerminalSettings>(
  'terminal.json',
  () => ({
    font_family: '',
    font_size: 13,
    line_height: 1,
    cursor_style: 'default',
    copy_on_select: true,
    copied_toast: true,
    clipboard_write: true,
    inline_images: true,
    scrollback_lines: 10_000,
    scroll_speed: 1,
    option_as_alt: false,
    pane_veil: true,
    link_actions: true,
    right_click_to_programs: false,
    shell: 'system',
    custom_shell: '',
    shell_args: ['-l'],
    shell_mode: 'auto',
    new_cwd: 'follow',
    cwd_path: '',
    max_terminals: 0,
    floating_cwd: '~',
    theme: '',
    imported_themes: [],
    quick_commands: [],
    zoom: 1
  }),
  {
    font_family: text,
    font_size: between(MIN_FONT, MAX_FONT),
    line_height: between(0.8, 2),
    cursor_style: (raw) => oneOf(raw, CURSORS),
    copy_on_select: flag,
    copied_toast: flag,
    clipboard_write: flag,
    inline_images: flag,
    scrollback_lines: whole(100, 1_000_000),
    scroll_speed: between(0.1, 5),
    option_as_alt: flag,
    pane_veil: flag,
    link_actions: flag,
    right_click_to_programs: flag,
    shell: (raw) => oneOf(raw, SHELLS),
    custom_shell: text,
    shell_args: strs,
    shell_mode: (raw) => oneOf(raw, MODES),
    new_cwd: (raw) => oneOf(raw, FOLDERS),
    cwd_path: text,
    max_terminals: whole(0, 100_000),
    floating_cwd: text,
    theme: text,
    imported_themes: (raw) => list(raw, NamedTheme.from),
    quick_commands: (raw) => list(raw, QuickCommand.from),
    zoom: between(0.5, 3)
  }
)

/** The current settings: the same object until they change. */
export const get = (): Readonly<TerminalSettings> => settings.get()

export const { onChange } = settings

/** macOS: Option is Alt. */
export const optionAsAlt = (): boolean => get().option_as_alt

/** The chosen colour theme; null: Cosmo's own. An imported theme comes before a built-in one of its name. */
export function chosenTheme(): NamedTheme | null {
  const { theme, imported_themes } = get()
  if (!theme) return null
  const named = (t: NamedTheme): boolean => t.name === theme
  return imported_themes.find(named) ?? builtinShared().find(named) ?? null
}

/** Change the settings and save them. */
export function set(change: (settings: TerminalSettings) => void): void {
  try {
    settings.update(change)
  } catch (e) {
    logWarn(`terminal settings not saved: ${reason(e)}`)
  }
}

export const TerminalSettings = {
  /** The size terminals draw text at: the setting times the zoom. */
  textSize: (s: TerminalSettings): number => Math.min(Math.max(s.font_size * s.zoom, MIN_FONT), MAX_FONT * 2),

  /** How many terminals may run at once. */
  terminalLimit: (s: TerminalSettings): number => s.max_terminals || AUTOMATIC_LIMIT,

  /** The folder a new terminal starts in. `follow`: the focused terminal's folder or the workspace's. */
  startDir(s: TerminalSettings, follow: string, workspace: string): string {
    if (s.new_cwd === 'workspace') return workspace
    if (s.new_cwd === 'home') return home.dir()
    if (s.new_cwd === 'follow' || !s.cwd_path.trim()) return follow
    const chosen = expandHome(s.cwd_path.trim())
    return fs.statSync(chosen, { throwIfNoEntry: false })?.isDirectory() ? chosen : follow
  }
}

/** `~` and `~/x` as the home folder. */
export const expandHome = (p: string): string => (/^~(?=$|[/\\])/.test(p) ? path.join(home.dir(), p.slice(1)) : p)

const projectFile = (cosmoDir: string): string => path.join(cosmoDir, 'quick-commands.json')

/** A workspace's own Quick Commands. */
export const projectCommands = (cosmoDir: string): QuickCommand[] => readJson(projectFile(cosmoDir), (raw) => list(raw, QuickCommand.from))

export const saveProjectCommands = (cosmoDir: string, commands: QuickCommand[]): void => writeJson(projectFile(cosmoDir), commands)
