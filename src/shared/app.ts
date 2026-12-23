import type { Chord } from './chord'
import type { Page } from './page'

/** What the window knows of the app as a whole. */

export interface Message {
  title: string
  detail?: string
  tone?: 'info' | 'ok' | 'err'
  /** The page that says it too: it is not told while that is on screen, and leads there else. */
  on?: { root: string; page: Page }
}

export interface Keys {
  chords: Record<string, Chord[]>
  custom: { chord: Chord; label: string }[]
}

export interface WorkspaceInfo {
  root: string
  /** The folder's name; the user's own name for it is in the prefs. */
  name: string
  git: boolean
  trusted: boolean
}

export interface RecentFolder {
  path: string
  name: string
  /** The path as the user would write it (`~/code/shop`). */
  shown: string
}

export interface WorkspaceList {
  open: WorkspaceInfo[]
  /** The one that was on screen last; null when none is open. */
  active: string | null
  /** Folders opened before and not open now, the newest first. */
  recent: RecentFolder[]
}

/** What trusting a workspace changes. */
export interface TrustQuestion {
  root: string
  name: string
  /** The folder as the user would write it (`~/code/shop`). */
  shown: string
  /** Commands of the repository that would run. */
  code: { setup: string[]; archive: string[]; hooks: { plugin: string; event: string; command: string }[] }
  git: boolean
  /** Agents would start without asking about the folder. */
  agents: boolean
  /** Sessions that come back once it is trusted. */
  resumes: number
}
