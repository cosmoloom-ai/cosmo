import { mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { isTrusted } from './config/workspace_trust'
import { slug } from './model'
import { current } from './plugin_catalog'
import { Context, Worktree } from './plugin_runtime/context'
import { type Event, type Hook, MANIFEST_JSON, manifestFile, platformSupported, type PluginManifest, readManifest } from './plugins/manifest'
import { type HookRun, pluginEnv, runLogged } from './plugins/run'
import { setOn, Switches } from './plugins/switches'
import * as skills from './skills'
import { logWarn, type Store, writeJson } from './store'
import { Home } from './user_plugins'
import { reason } from './util/paths'

export { cosmoBinPath, shellCommand } from './plugins/command'
export * from './plugins/manifest'
export { appendLog } from './plugins/run'
export { setOn, type Switched, Switches } from './plugins/switches'

/**
 * Plugins: bundles of skills, and of hooks that run on Cosmo's events. Cosmo's own ship with it; a workspace's live in
 * `.cosmo/plugins/<id>/` with their skills under `skills/`; those installed for every project are in `user_plugins`. Which of the
 * first two are on, and which single skills, is in `plugins/switches`.
 *
 * Workspace plugins come with the repository, so they are off until turned on, and since that file comes with it too, no hook runs in a
 * workspace the user has not trusted.
 */
export interface Plugin {
  manifest: PluginManifest
  built_in: boolean
  enabled: boolean
  /** Its folder; null for Cosmo's own. */
  dir: string | null
}

/** Cosmo's own and the workspace's plugins; without a workspace Cosmo's own. */
export function load(store: Store | null): Plugin[] {
  const switches = new Switches(store)
  const own = current().plugins.map((manifest) => ({ manifest, built_in: true, enabled: switches.isOn('plugins', manifest.id), dir: null }))
  if (!store) return own
  const theirs = folders(store.pluginsDir()).flatMap((name) => {
    const dir = path.join(store.pluginsDir(), name)
    const manifest = workspaceManifest(dir)
    if (!manifest) return []
    manifest.id ||= name
    return [{ manifest, built_in: false, enabled: switches.chosenHere('plugins', manifest.id) ?? false, dir }]
  })
  return [...own, ...theirs]
}

function folders(dir: string): string[] {
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

function workspaceManifest(dir: string): PluginManifest | null {
  const file = manifestFile(dir)
  if (!file) return null
  try {
    return readManifest(file)
  } catch (e) {
    logWarn(reason(e))
    return null
  }
}

/** The workspace's own plugins that are on. */
const activeHere = (store: Store): Plugin[] => load(store).filter((plugin) => plugin.enabled && !plugin.built_in)

export const setEnabled = (store: Store, id: string, enabled: boolean): void => setOn(store, 'plugins', [id], enabled)

/** Create a workspace plugin for the user to fill in; it is on. Returns its id. */
export function scaffold(store: Store, name: string): string {
  const id = slug(name)
  const dir = path.join(store.pluginsDir(), id)
  if (manifestFile(dir)) throw new Error(`there already is a plugin in ${dir}`)
  const command = process.platform === 'win32' ? 'echo task done: %COSMO_TASK_ID%' : 'echo task done: $COSMO_TASK_ID'
  writeJson(path.join(dir, MANIFEST_JSON), { id, name, description: '', version: '0.1.0', skills: [], hooks: [{ event: 'task_done', command }] })
  mkdirSync(path.join(dir, 'skills'), { recursive: true })
  setEnabled(store, id, true)
  return id
}

// ---- skills -----------------------------------------------------------------------

/** The skills in the folder of a workspace's plugin; Cosmo's own have none. */
export const skillsOf = ({ manifest, dir }: Plugin): skills.Skill[] => (dir ? skills.readDirSkills(path.join(dir, 'skills'), { kind: 'plugin', value: manifest.id }) : [])

/**
 * The skills that are on, one per name: Cosmo's own (of the plugins that are on), those of the user's installed plugins, those of the
 * workspace's plugins, and the workspace's. Where two share a name the first in this order counts. Without a workspace, what every one gets.
 */
export function activeSkills(store: Store | null): skills.Skill[] {
  const switches = new Switches(store)
  const plugins = load(store).filter((plugin) => plugin.enabled)
  const own = new Set(plugins.filter((plugin) => plugin.built_in).flatMap((plugin) => plugin.manifest.skills))
  const all = [
    ...skills.builtIn().filter((skill) => own.has(skill.name)),
    ...Home.user().skills(),
    ...plugins.flatMap(skillsOf),
    ...(store ? skills.workspace(store) : []),
  ].filter(({ name }) => switches.isOn('skills', name))
  const byName = new Map(all.reverse().map((skill) => [skill.name, skill]))
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1))
}

/** Write Cosmo's own active skills into `.cosmo/skills/` (when a workspace opens). */
export const installSkills = (store: Store): Promise<number> => skills.installBuiltIns(store, activeSkills(store))

// ---- hooks ------------------------------------------------------------------------

/** The hooks of the workspace's plugins that are on, with their plugin's id: commands from the repository, shown when asking to trust it. */
export const workspaceHooks = (store: Store): [plugin: string, hook: Hook][] =>
  activeHere(store).flatMap(({ manifest }) => manifest.hooks.map((hook): [string, Hook] => [manifest.id, hook]))

/** The hooks for `event` of the workspace's plugins, plugin by plugin. They run in the workspace. */
function workspaceRuns(store: Store, root: string, event: Event): HookRun[][] {
  const log = path.join(store.runsDir(), 'hooks.log')
  return activeHere(store).map(({ manifest, dir }) =>
    manifest.hooks
      .filter((hook) => hook.event === event && platformSupported(hook.platforms, manifest.platforms))
      .map((hook) => ({ plugin: manifest.id, plugin_root: dir!, cwd: root, command: hook.command, dirs: null, log })),
  )
}

/**
 * Run every hook for `event`, of the workspace's plugins and of the installed ones; never in a workspace the user has not trusted. A
 * plugin's own hooks run in the order of its manifest, the plugins side by side. Resolves when all have ended, and never rejects: what
 * they did is in their logs. `vars` tell what the event is about (`run_id`, `task_id`, `pane_id`, `worktree_path`…).
 */
export async function fire(store: Store, root: string, event: Event, vars: Record<string, string> = {}): Promise<void> {
  try {
    const plugins = [...workspaceRuns(store, root, event), ...Home.user().hookRuns(event)].filter((hooks) => hooks.length)
    if (!plugins.length || !isTrusted(root)) return
    const env = eventEnv(event, root, vars)
    const context = eventContext(event, root, vars)
    const runInOrder = async (hooks: HookRun[]) => {
      for (const hook of hooks) await runLogged(hook, event, { ...pluginEnv(hook, context), ...env })
    }
    await Promise.all(plugins.map(runInOrder))
  } catch (e) {
    logWarn(`the hooks for ${event} did not run: ${reason(e)}`)
  }
}

/** The event's own variables: its name, each of `vars` as `COSMO_<NAME>`, and all of it as JSON. */
function eventEnv(event: Event, root: string, vars: Record<string, string>): Record<string, string> {
  const data = { workspace: root, ...vars }
  return {
    ...Object.fromEntries(Object.entries(vars).map(([name, value]) => [`COSMO_${name.toUpperCase()}`, value])),
    COSMO_EVENT: event,
    COSMO_PLUGIN_EVENT: event,
    COSMO_PLUGIN_EVENT_JSON: JSON.stringify({ ...data, event, data }),
  }
}

/** The event's workspace, and the terminal and worktree it is about. */
function eventContext(event: Event, root: string, { pane_id, run_id, cwd, agent, agent_status: status, worktree_path, branch }: Partial<Record<string, string>>): Context {
  const context: Context = { ...Context.forWorkspace(root, 'event'), request_id: event }
  const id = pane_id || run_id
  if (id) context.terminal = { id, ...(cwd && { cwd }), ...(agent && { agent }), ...(status && { status }) }
  return worktree_path ? Context.inside(context, worktree_path, Worktree.of(root, worktree_path, branch)) : context
}
