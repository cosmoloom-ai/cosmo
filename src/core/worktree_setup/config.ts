import path from 'node:path'
import { isTrusted } from '../config/workspace_trust'
import { logWarn, type Store } from '../store'
import { bool, fields, listOf, optStr, str, strs } from '../util/fields'
import { load as loadMeta } from '../worktree_meta'
import { readRepoFiles, unique } from './repo_files'

/** A terminal tab every new worktree opens once. */
export interface DefaultTab {
  title: string
  command: string
  /** `#RGB` or `#RRGGBB`. */
  color: string | null
}

export const DefaultTab = {
  from(raw: unknown): DefaultTab {
    const f = fields(raw)
    return { title: str(f.title, ''), command: str(f.command, ''), color: optStr(f.color) }
  }
}

/** What is done in a repository's worktrees. The scripts get the variables of `setupEnv`. */
export interface WorktreeConfig {
  /** Run in every new worktree before its agent starts. */
  setup: string[]
  /** Run in a worktree just before it is deleted. */
  archive: string[]
  /** Git-ignored files (a `.env`) copied from the main checkout. */
  include: string[]
  /** Git-ignored folders linked from the main checkout. */
  shared: string[]
  /** Copy installed packages (`node_modules`, a Python environment), unless the setup scripts install them. */
  dependencies: boolean
  /** Terminal tabs opened once in each new worktree. */
  tabs: DefaultTab[]
}

export const WorktreeConfig = {
  from(raw: unknown): WorktreeConfig {
    const f = fields(raw)
    return {
      setup: strs(f.setup),
      archive: strs(f.archive),
      include: strs(f.include),
      shared: strs(f.shared),
      dependencies: bool(f.dependencies, true),
      tabs: listOf(DefaultTab.from)(f.tabs)
    }
  },
  default: (): WorktreeConfig => WorktreeConfig.from(undefined)
}

/** The commands that run a script of several lines: on Unix one shell script, on Windows each line on its own. */
export function scriptCommands(script: string): string[] {
  if (process.platform !== 'win32') return [`set -e\n${script.trimEnd()}`]
  return script.split('\n').map((line) => line.trim()).filter((line) => line && !/^(::|#|rem )/i.test(line))
}

/** The script to edit that these commands came from. */
export const scriptText = (commands: readonly string[]): string => commands.map((command) => command.replace(/^set -e\n/, '')).join('\n')

/**
 * The worktree settings as written, scripts included, to show what trusting the workspace would run. `.cosmo/worktree.json` has the
 * last word on scripts and tabs; lists of files from it and from the repository's own files are joined.
 */
export function worktreeConfigAsWritten(store: Store): WorktreeConfig {
  const cfg = store.readJson('worktree.json', WorktreeConfig.from)
  const repo = readRepoFiles(path.dirname(store.root()))
  for (const name of ['setup', 'archive'] as const) {
    if (!cfg[name].length && repo[name]) cfg[name] = scriptCommands(repo[name])
  }
  return {
    ...cfg,
    tabs: cfg.tabs.length ? cfg.tabs : repo.tabs,
    shared: unique([...cfg.shared, ...repo.shared]),
    include: unique([...cfg.include, ...repo.include])
  }
}

/** Without what runs by itself: the scripts, and the commands of tabs (these open as plain terminals). */
export const withoutSetup = (cfg: WorktreeConfig): WorktreeConfig => ({ ...cfg, setup: [], tabs: cfg.tabs.map((tab) => ({ ...tab, command: '' })) })

/**
 * The worktree settings to act on. The files come with the repository, so its scripts and the commands of its tabs are left out until
 * the user trusted the workspace; copied and linked files always apply.
 */
export function worktreeConfig(store: Store): WorktreeConfig {
  const cfg = worktreeConfigAsWritten(store)
  if (!isTrusted(path.dirname(store.root()))) {
    if (cfg.setup.length || cfg.archive.length || cfg.tabs.some((tab) => tab.command)) {
      logWarn(`skipping the setup and archive scripts and tab commands of ${path.dirname(store.root())}: the workspace is not trusted`)
    }
    return { ...withoutSetup(cfg), archive: [] }
  }
  // The user turned setup off for this repository.
  return loadMeta(store).setup === 'skip' ? withoutSetup(cfg) : cfg
}
