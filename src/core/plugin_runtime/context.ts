import path from 'node:path'
import { canonical, samePath } from '../util/paths'

/** The git checkout an invocation is about. */
export interface Worktree {
  /** The repository's folder name. */
  repo: string
  /** Its main checkout. */
  root: string
  /** This checkout. */
  path: string
  /** A linked worktree, not the main checkout. */
  linked: boolean
  branch?: string
}

export interface WorkspaceInfo {
  /** The workspace's folder, also its id. */
  path: string
  name: string
  /** Where it happened, when not in the workspace's own folder (a worktree, a terminal's folder). */
  cwd?: string
  worktree?: Worktree
}

/** A shell's terminal or an agent session. */
export interface TerminalInfo {
  /** The terminal's id, or the session's run id. */
  id: string
  cwd?: string
  /** The agent in it (`claude`, `codex`…). */
  agent?: string
  /** `idle`, `working`, `blocked` or `done`. */
  status?: string
}

/** What a plugin's command was invoked about, as it finds it in `COSMO_PLUGIN_CONTEXT_JSON`. What does not apply is left out. */
export interface Context {
  /** `palette`, `keybinding`, `menu`, `link_click`, `startup`, `event`, `pane`, `cli`, `api`… */
  source: string
  request_id?: string
  workspace?: WorkspaceInfo
  terminal?: TerminalInfo
  /** The selected text an action runs on. */
  selection?: string
  /** The clicked link a handler took. */
  link?: { url: string; handler: string }
}

export const Worktree = {
  of: (root: string, checkout: string, branch?: string): Worktree => ({
    ...{ repo: folderName(root), root, path: checkout, linked: !samePath(canonical(root), canonical(checkout)) },
    ...(branch ? { branch } : {}),
  }),
}

export const Context = {
  forWorkspace: (root: string, source: string): Context => ({ source, workspace: { path: root, name: folderName(root) } }),

  /** The `cosmo` command's: the workspace and terminal it runs in, else the folder it was started in. */
  fromEnv(source = 'cli'): Context {
    const cwd = process.cwd()
    const id = given('COSMO_PANE_ID') ?? given('COSMO_RUN_ID')
    return { ...Context.forWorkspace(given('COSMO_WORKSPACE') ?? cwd, source), ...(id ? { terminal: { id, cwd } } : {}) }
  },

  /** The same, in another folder: a worktree of the workspace or a terminal's. */
  inside: (context: Context, cwd: string, worktree?: Worktree): Context =>
    context.workspace ? { ...context, workspace: { ...context.workspace, cwd, ...(worktree ? { worktree } : {}) } } : context,
}

const folderName = (dir: string): string => path.basename(dir) || dir
const given = (name: string): string | null => (process.env[name]?.trim() ? process.env[name]! : null)
