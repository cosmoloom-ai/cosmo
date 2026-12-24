import type { Look } from './theme'

/** The window's own choices, kept in `app.json` beside the core's `config.json`. */
export interface Prefs {
  notify: boolean
  sound: boolean
  open_last: boolean
  /** Open workspaces in the sidebar's order; `null` in a file from before there were several. */
  open_workspaces: string[] | null
  active_workspace: string | null
  /** What the launcher was left at. */
  access: 'inherit' | 'cli' | 'plan' | 'auto' | 'full'
  new_worktree: boolean
  /** The agents that worked side by side; empty: the default agent alone. */
  launch_with: string[]
  /** One agent for all of it, or several at the same time. */
  changes_open: boolean
  /** The changes beside a task, in percent of its page. */
  changes_width: number
  /** The browser in their place. */
  browser_width: number
  /** The panel beside a diagram, and its width in points. */
  diagram_details: boolean
  diagram_details_width: number
  animations: boolean
  notices: NoticePrefs
  /** `microphone`: the chosen one's id in the window; empty: the system's. */
  voice: { model: string; language: string; microphone: string }
  status_bar: boolean
  /** `agent`: only while an agent works. */
  keep_awake: 'on' | 'agent' | 'off'
  look: Look
  /** Template with `{workspace}`, `{branch}`, `{agent}`, `{needs}`; empty: Cosmo. */
  window_title: string
  sidebar: SidebarPrefs
  chat: { text_size: number; width: ChatWidth }
  updates: UpdatePrefs
  onboarding: 'pending' | 'done'
  tips_seen: string[]
  pet: boolean
  settings_size: [width: number, height: number] | null
  /** How diffs are shown; `authors`: marks who wrote a line also where only one agent worked; `folders`: the changed files stand under their folders. */
  diff: { split: boolean; wrap: boolean; spaces: boolean; authors: boolean; folders: boolean }
  window_blur: boolean
  /** Ask before Cosmo quits while agents or terminals run. */
  ask_to_quit: boolean
  /** Cosmo in the menu bar, or the tray. */
  menu_bar: boolean
  /** Of which defaults the file was written: 1 since the pet and the animations are on from the start. */
  defaults: number
}

export type ChatWidth = 'narrow' | 'normal' | 'wide' | 'full'
export type ToastPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export interface NoticePrefs {
  needs_you: boolean
  finished: boolean
  errors: boolean
  /** A notice is shown only if the session is still so after this long. */
  delay_ms: number
  position: ToastPosition
  volume: number
  /** Own sound files; a relative path starts at the config folder. */
  sound_done: string | null
  sound_request: string | null
  agent_sounds: Record<string, 'default' | 'on' | 'off'>
}

export interface SidebarPrefs {
  /** Folded groups: a workspace's root, or `root|worktree path`. */
  folded: string[]
  width: number
  hidden: boolean
  /** Names, emoji and colours the user gave to workspaces, by root. */
  ws_names: Record<string, string>
  ws_icons: Record<string, string>
  ws_colors: Record<string, string>
  /** Editors in the Open in menu; empty: every one found. */
  open_in: string[]
  pinned_runs: string[]
  status_symbols: boolean
}
export const SIDEBAR_WIDTH = { least: 200, most: 420, normal: 272 } as const

export interface UpdatePrefs {
  /** `check`: say so, and install when asked; `auto`: install when Cosmo quits. */
  mode: 'off' | 'check' | 'auto'
  channel: 'stable' | 'preview'
  delay_days: number
  /** This version is offered despite the delay. */
  skip_delay_for?: string
}

export const DEFAULT_PREFS: Prefs = {
  notify: true, sound: true, open_last: true, open_workspaces: null, active_workspace: null, access: 'auto', new_worktree: true, launch_with: [],
  changes_open: true, changes_width: 46, browser_width: 52, diagram_details: true, diagram_details_width: 288, animations: true,
  notices: { needs_you: true, finished: true, errors: true, delay_ms: 1000, position: 'bottom-right', volume: 100, sound_done: null, sound_request: null, agent_sounds: {} },
  voice: { model: 'base', language: 'auto', microphone: '' }, status_bar: true, keep_awake: 'off', look: { dark_theme: null, light_theme: null, accent: null, custom: {} }, window_title: '',
  sidebar: {
    folded: [], width: SIDEBAR_WIDTH.normal, hidden: false, ws_names: {}, ws_icons: {}, ws_colors: {}, open_in: [], pinned_runs: [],
    status_symbols: false
  },
  chat: { text_size: 13, width: 'normal' }, updates: { mode: 'check', channel: 'stable', delay_days: 0 }, onboarding: 'pending', tips_seen: [], pet: true, settings_size: null, diff: { split: false, wrap: false, spaces: false, authors: false, folders: false }, window_blur: false, ask_to_quit: true, menu_bar: true, defaults: 1
}

/** The sizes a chat's text can have, in points. */
export const CHAT_TEXT = { least: 11, most: 20 } as const

/** A change to some of the choices; groups (`notices`, `sidebar`…) may be given in part too. */
export type PrefsPatch = { [K in keyof Prefs]?: Prefs[K] extends readonly unknown[] | null ? Prefs[K] : Prefs[K] extends object ? Partial<Prefs[K]> : Prefs[K] }

const isGroup = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The choices with a change applied. Maps in a group (`ws_names`…) are replaced whole, so an entry can be taken out. */
export function patchPrefs(prefs: Prefs, patch: PrefsPatch): Prefs {
  const next = { ...prefs } as Record<string, unknown>
  for (const [key, value] of Object.entries(patch)) next[key] = isGroup(value) ? { ...(next[key] as object), ...value } : value
  return next as unknown as Prefs
}
