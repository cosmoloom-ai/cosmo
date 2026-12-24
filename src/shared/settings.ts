import type { AppConfig } from '../core/config'
import type { Phase } from '../core/update'
import type { CustomCommand, Diagnostic } from '../core/keybindings'
import type { Secret } from '../core/project_env'
import type { Env } from '../core/providers'
import type { SetupPolicy } from '../core/worktree_meta'
import type { WorktreeConfig } from '../core/worktree_setup'
import type { RepoSettings } from '../core/worktree_setup/repo_files'

/** What the pages of the settings show, beside the preferences (`prefs.ts`). */

/** The app's settings (`config.json`) that a window shows and changes as they are; the agents have calls of their own. */
export const APP_SETTINGS = [
  'theme', 'locale', 'worktree_dir', 'permission_hold_secs', 'trust_workspaces', 'hibernate_after_mins', 'auto_continue_after_limit', 'pass_on_after_limit', 'helper_max_tokens',
  'keep_running_in_background', 'resume_agents_on_restore', 'continue_cut_turns', 'terminal_history', 'cosmo_mcp_server', 'project_context', 'run_checks', 'lean_start', 'teams'
] as const satisfies readonly (keyof AppConfig)[]
export type AppSettings = Pick<AppConfig, (typeof APP_SETTINGS)[number]>

/** What runs now and would be stopped. */
export interface Running {
  agents: number
}

/** The first steps with Cosmo, and which are done. */
export const GUIDE_STEPS = ['agent', 'workspace', 'session', 'worktree', 'cli'] as const
export type GuideStep = (typeof GUIDE_STEPS)[number]
export type Guide = Record<GuideStep, boolean>

export type SoundKind = 'done' | 'request'
/** Of the files a sound may be. */
export const SOUND_TYPES = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'] as const

/** Folders of Cosmo's own that can be shown in the file manager. */
export type OwnFolder = 'settings' | 'log' | 'worktrees'
export interface About {
  version: string
  /** What it runs on: `Electron 45.0.0`, `Chromium …`, `Node …`. */
  engines: string
}

export interface UpdateState {
  version: string
  phase: Phase
  /** The newer version that was found. */
  offered: string | null
  /** The one that goes in at a restart. */
  ready: string | null
  /** What this version brought (Markdown), when an update installed it. */
  notes: string | null
  /** Nobody was told of them yet. */
  is_new: boolean
}

/** `keybindings.json` beyond the chords of the actions, which every window has. */
export interface KeyFile {
  problems: Diagnostic[]
  commands: CustomCommand[]
  /** The file as the user would write its path. */
  shown: string
}

/** `.cosmo/worktree.json` with its scripts as texts. */
export interface WorktreeScripts extends Omit<WorktreeConfig, 'setup' | 'archive'> {
  setup: string
  archive: string
}

/** What one workspace starts with. The values of its secrets stay in the main process. */
export interface ProjectSettings {
  /** The folder as the user would write it (`~/code/shop`). */
  shown: string
  vars: Env
  secrets: Secret[]
  /** What Cosmo's own `.cosmo/worktree.json` says. */
  worktree: WorktreeScripts
  /** Whether the setup script runs in a new worktree. */
  setup_policy: SetupPolicy
  /** What the repository's own files say. Its scripts and tabs count where Cosmo's file has none; its lists of files are added. */
  repository: RepoSettings
}
