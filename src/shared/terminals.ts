import type { Pane } from '../core/panes'
import type { AgentKind } from '../core/providers/types'
import type { WorkStatus } from './work'

/** In place of a workspace's folder: the floating terminal, which belongs to none. */
export const FLOATING = ''

/** A terminal, by its workspace and its id there. A session's own has the id of its pane (`sessionPane`). */
export interface TerminalKey {
  root: string
  id: string
}

/** What the window shows of a terminal around its screen. */
export interface TerminalInfo {
  id: string
  /** "Terminal 2". */
  n: number
  /** The name the user gave it. */
  name: string | null
  /** What its program calls itself; empty: nothing. */
  title: string
  cwd: string
  /** The folder as it is read (`~/code/shop`). */
  folder: string
  /** The worktree or subfolder it is in; null: the workspace's own folder. */
  place: string | null
  status: 'waiting' | 'starting' | 'running' | 'failed'
  error: string | null
  /** It runs one program and goes with it. */
  temp: boolean
  /** An agent the user started in it by hand. */
  agent: TerminalAgent | null
  /** What its program reports: 0 to 100, or that it works. */
  progress: TerminalProgress | null
  /** It rang while nobody looked. */
  bell: boolean
}

export interface TerminalAgent {
  /** Null: one that is not in the catalogue. */
  kind: AgentKind | null
  label: string
  status: WorkStatus
  /** Why it waits, when it says so. */
  message: string | null
}

export interface TerminalProgress {
  state: 'normal' | 'error' | 'busy' | 'paused'
  percent: number
}

export const TAB_COLORS = ['red', 'orange', 'green', 'teal', 'blue', 'violet'] as const
export type TabColor = (typeof TAB_COLORS)[number]

/** The tab colour nearest to `#RGB` or `#RRGGBB`; null for a grey. */
export function tabColorOf(hex: string): TabColor | null {
  const digits = hex.replace('#', '')
  const [r, g, b] = [0, 1, 2].map((i) => parseInt(digits.length === 3 ? digits[i]!.repeat(2) : digits.slice(i * 2, i * 2 + 2), 16)) as [number, number, number]
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)]
  const range = most - least
  if (range < 24) return null
  const hue = 60 * (most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4)
  return hue < 15 || hue >= 345 ? 'red' : hue < 65 ? 'orange' : hue < 160 ? 'green' : hue < 195 ? 'teal' : hue < 250 ? 'blue' : 'violet'
}

/** A tab: terminals and sessions, split. */
export type TerminalTab = Pane & { name?: string; color?: string; pinned?: boolean }

export interface TerminalList {
  tabs: readonly TerminalTab[]
  terminals: readonly TerminalInfo[]
}

/** What a click on something in a terminal leads to, where the window has to go on. */
export type LinkTarget = { kind: 'file'; root: string; path: string; line: number | null } | { kind: 'session'; root: string; id: string } | null

/** Part of a line that leads somewhere, in UTF-16 units. */
export interface TextLink {
  start: number
  end: number
}

/** Changes of how a tab is split, by the pane they start from. */
export type LayoutEdit =
  | { kind: 'shares'; path: number[]; shares: number[] }
  | { kind: 'resize'; dir: 'left' | 'right' | 'up' | 'down' }
  | { kind: 'swap'; with: string }
  | { kind: 'equalize'; path: number[] | null }

/** OSC 9;4 as it came (`4;1;50`). */
export function readProgress(raw: string): TerminalProgress | null {
  const [, state, value] = /^4;([0-4])(?:;(\d+))?/.exec(raw) ?? []
  const kind = ({ 1: 'normal', 2: 'error', 3: 'busy', 4: 'paused' } as const)[Number(state) as 1]
  return kind ? { state: kind, percent: Math.min(Number(value ?? 0), 100) } : null
}
