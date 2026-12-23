import { readFileSync, realpathSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { configDir } from './config/dir'
import { type Event, platformSupported, type PluginManifest } from './plugins/manifest'
import type { HookRun } from './plugins/run'
import { readDirSkills, type Skill } from './skills/skill'
import { readJson, updateJson } from './store'
import { fetchCheckout } from './user_plugins/fetch'
import { children, isYoung, readChecked, removeDir } from './user_plugins/folder'
import { folderName } from './user_plugins/folder_name'
import { INSTALLING, Prepared } from './user_plugins/prepared'
import { GithubSource, Source } from './user_plugins/source'
import { bool, fields, list, str } from './util/fields'
import { removeWhere } from './util/lists'
import { canonical, comparable, inside, reason } from './util/paths'

export { Prepared } from './user_plugins/prepared'
export { GithubSource, Source, type SourceKind } from './user_plugins/source'

/**
 * Plugins the user installed for every project, from GitHub (`owner/repo[/folder…]`) or a linked folder. An install is prepared first: the
 * files are fetched and checked, and everything the plugin would run is shown; only the user's yes installs it. Updates go to a new folder.
 * In Cosmo's settings folder:
 *
 * ```text
 * plugins/registry.json                         what is installed, on or off
 * plugins/installations/<id>/<commit>/checkout  from GitHub
 * plugins/config/<id>/                          COSMO_PLUGIN_CONFIG_DIR, kept when the plugin is removed
 * plugins/state/<id>/                           COSMO_PLUGIN_STATE_DIR, kept too
 * plugins/logs/<id>.log                         what its commands did
 * plugins/tmp/                                  prepared installs
 * ```
 */

/** A registry entry. */
export interface Installed {
  id: string
  name: string
  version: string
  enabled: boolean
  /** The folder its manifest is in: in the installation's checkout, or the linked folder. */
  root: string
  source: Source
}

const Installed = {
  /** What a newer Cosmo added stays in it. */
  from(raw: unknown): Installed {
    const f = fields(raw)
    const id = str(f.id)
    return { ...f, id, name: str(f.name, id), version: str(f.version, ''), enabled: bool(f.enabled, false), root: str(f.root, ''), source: Source.from(f.source) }
  },
  toJson: (entry: Installed) => ({ ...entry, source: Source.toJson(entry.source) }),
}

/** The registry as it is written; unlike `Installed`, `source` leaves out what is not known. */
const Registry = {
  from(raw: unknown) {
    const file = fields(raw)
    const plugins = list(file.plugins, Installed.from)
    return { plugins, toJSON: () => ({ ...file, plugins: plugins.map(Installed.toJson) }) }
  },
}

/** An installed plugin with its manifest as it is now. */
export interface UserPlugin {
  entry: Installed
  /** null: gone or no longer valid (`warnings` says why). */
  manifest: PluginManifest | null
  warnings: string[]
}

/** An enabled plugin with a valid manifest. */
export type ActivePlugin = UserPlugin & { manifest: PluginManifest }

/** Where installed plugins live. */
export class Home {
  constructor(
    readonly dir: string,
    /** Repositories are fetched from `<base>/<owner>/<repo>.git`. */
    private readonly githubBase = 'https://github.com',
  ) {}

  static user = (): Home => new Home(path.join(configDir(), 'plugins'))

  private registryFile = (): string => path.join(this.dir, 'registry.json')

  /** The plugin's settings folder, such as for its `.env`. */
  configDir = (id: string): string => path.join(this.dir, 'config', folderName(id))
  stateDir = (id: string): string => path.join(this.dir, 'state', folderName(id))
  logFile = (id: string): string => path.join(this.dir, 'logs', `${folderName(id)}.log`)
  installationsDir = (id: string): string => path.join(this.dir, 'installations', folderName(id))

  async ensureUserDirs(id: string): Promise<void> {
    for (const dir of [this.configDir(id), this.stateDir(id)]) await fs.mkdir(dir, { recursive: true })
  }

  /** The plugin's log, empty before anything ran. */
  readLog(id: string): string {
    try {
      return readFileSync(this.logFile(id), 'utf8')
    } catch {
      return ''
    }
  }

  // ---- what is installed ----------------------------------------------------------

  registry = (): Installed[] => readJson(this.registryFile(), Registry.from).plugins

  private edit = <R>(change: (plugins: Installed[]) => R): R => updateJson(this.registryFile(), Registry.from, ({ plugins }) => change(plugins))

  /** Every installed plugin, by id. */
  list(): UserPlugin[] {
    return this.registry()
      .map((entry) => {
        try {
          return { entry, ...readChecked(entry.root) }
        } catch (e) {
          return { entry, manifest: null, warnings: [reason(e)] }
        }
      })
      .sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1))
  }

  /** The plugins that take part: enabled, and their manifest is valid. */
  active = (): ActivePlugin[] => this.list().filter((plugin): plugin is ActivePlugin => plugin.entry.enabled && plugin.manifest !== null)

  /** An installed plugin by its id or the GitHub shorthand it came from. */
  find(target: string): Installed {
    const github = target.includes('/') ? GithubSource.parse(target) : null
    const found = this.registry().find((plugin) => (github ? GithubSource.names(github, plugin.source) : plugin.id === target))
    if (!found) throw notInstalled(target)
    return found
  }

  setEnabled(id: string, enabled: boolean): void {
    this.edit((plugins) => {
      const plugin = plugins.find((p) => p.id === id)
      if (!plugin) throw notInstalled(id)
      plugin.enabled = enabled
    })
  }

  /** Unregister a plugin (by id or shorthand) and delete its files, but not its config and state. */
  async remove(target: string): Promise<Installed> {
    const entry = this.find(target)
    this.edit((plugins) => removeWhere(plugins, (p) => p.id === entry.id))
    await this.cleanup()
    return entry
  }

  /** The skills of the plugins that take part. */
  skills = (): Skill[] => this.active().flatMap(({ entry }) => pluginSkills(entry.root, entry.id))

  /** A command of the plugin `entry`: it runs in the plugin's folder and logs to the plugin's log. */
  commandRun({ id, root }: Installed, command: HookRun['command']): HookRun {
    return { plugin: id, plugin_root: root, cwd: root, command, dirs: { config: this.configDir(id), state: this.stateDir(id) }, log: this.logFile(id) }
  }

  /** The hooks for `event` that run on this system, plugin by plugin. */
  hookRuns(event: Event): HookRun[][] {
    return this.active().map(({ entry, manifest }) =>
      manifest.hooks.filter((h) => h.event === event && platformSupported(h.platforms, manifest.platforms)).map((h) => this.commandRun(entry, h.command)),
    )
  }

  // ---- installing -----------------------------------------------------------------

  /** Fetch `owner/repo[/folder]` and check it. Nothing is installed until `install()` of the result; `cancel()` drops it. */
  async prepareInstall(spec: string, reference: string | null = null): Promise<Prepared> {
    return (await this.fetch(GithubSource.parse(spec), reference?.trim() || null, null))!
  }

  /** Fetch what an installed GitHub plugin came from again; null when that has not changed. */
  async prepareUpdate(target: string): Promise<Prepared | null> {
    const entry = this.find(target)
    if (entry.source.kind !== 'github') throw new Error(`plugin ${entry.id} is linked from a folder; links aren't updated`)
    const github = Source.github(entry.source)
    if (!github) throw new Error(`plugin ${entry.id} doesn't record the repository it came from`)
    return this.fetch(github, entry.source.requested_ref, entry)
  }

  /** Check a folder (or the manifest file in it) for linking: it is used where it is. */
  async prepareLink(place: string): Promise<Prepared> {
    const target = path.resolve(place)
    const stat = statSync(target, { throwIfNoEntry: false })
    if (!stat) throw new Error(`no folder ${target}`)
    const root = realpathSync.native(stat.isFile() ? path.dirname(target) : target)
    const { manifest, warnings } = readChecked(root)
    return new Prepared(this, { manifest, warnings, root, skills: pluginSkills(root, manifest.id), source: Source.local(), replaces: this.byId(manifest.id), update_of: null, staging: null })
  }

  private byId = (id: string): Installed | null => this.registry().find((plugin) => plugin.id === id) ?? null

  private async fetch(github: GithubSource, reference: string | null, updateOf: Installed | null): Promise<Prepared | null> {
    const tmp = path.join(this.dir, 'tmp')
    await fs.mkdir(tmp, { recursive: true })
    const staging = await fs.mkdtemp(path.join(tmp, 'fetch-'))
    try {
      const checkout = path.join(staging, 'checkout')
      const commit = await fetchCheckout(`${this.githubBase}/${github.owner}/${github.repo}.git`, reference, checkout)
      const prepared = commit === updateOf?.source.resolved_commit ? null : this.checkFetched(github, reference, commit, staging, updateOf)
      if (!prepared) await removeDir(staging)
      return prepared
    } catch (e) {
      await removeDir(staging)
      throw e
    }
  }

  private checkFetched(github: GithubSource, reference: string | null, commit: string, staging: string, updateOf: Installed | null): Prepared {
    const checkout = path.join(staging, 'checkout')
    const root = path.join(checkout, github.subdir ?? '')
    // A link in the repository could lead out of it.
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory() || !inside(root, checkout)) throw new Error(`${GithubSource.display(github)} has no folder ${github.subdir}`)
    const { manifest, warnings } = readChecked(root)
    if (updateOf && manifest.id !== updateOf.id) throw new Error(`the update source now holds plugin ${manifest.id}, not ${updateOf.id}`)
    const replaces = this.byId(manifest.id)
    if (replaces) refuseOverLink(replaces)
    const source: Source = { ...github, kind: 'github', requested_ref: reference, resolved_commit: commit, managed_path: null, installed_unix_ms: Date.now() }
    return new Prepared(this, { manifest, warnings, root, skills: pluginSkills(root, manifest.id), source, replaces, update_of: updateOf, staging })
  }

  /**
   * Put `entry` in the registry. An update replaces only the entry it was prepared from; a GitHub install never replaces a link. Updates
   * and reinstalls stay on or off as they were; a link starts on.
   */
  register(entry: Installed, updateOf: Installed | null): Installed {
    return this.edit((plugins) => {
      const at = plugins.findIndex((plugin) => plugin.id === entry.id)
      const present = plugins[at]
      if (updateOf && !(present?.root === updateOf.root && present.source.resolved_commit === updateOf.source.resolved_commit)) {
        throw new Error(`plugin ${updateOf.id} changed while it was being updated; update it again`)
      }
      if (present && entry.source.kind === 'github') refuseOverLink(present)
      const enabled = present && entry.source.kind === 'github' ? present.enabled : true
      const added = { ...entry, enabled }
      plugins.splice(present ? at : plugins.length, present ? 1 : 0, added)
      return added
    })
  }

  /** Delete the installations the registry does not name and prepared installs older than a day. What the system does not let go of yet is tried again next time. */
  async cleanup(): Promise<void> {
    const kept = new Set(this.registry().flatMap(({ source }) => (source.managed_path ? [place(path.dirname(source.managed_path))] : [])))
    for (const plugin of await children(path.join(this.dir, 'installations'))) {
      for (const installation of await children(plugin)) {
        // Another Cosmo may be building it right now.
        if (!kept.has(place(installation)) && !(await isYoung(path.join(installation, INSTALLING)))) await removeDir(installation)
      }
      // Only when nothing is left in it.
      await fs.rmdir(plugin).catch(() => {})
    }
    for (const staging of await children(path.join(this.dir, 'tmp'))) if (!(await isYoung(staging))) await removeDir(staging)
  }
}

const notInstalled = (target: string): Error => new Error(`plugin not installed: ${target}`)
const place = (dir: string): string => comparable(canonical(dir))
const pluginSkills = (root: string, id: string): Skill[] => readDirSkills(path.join(root, 'skills'), { kind: 'plugin', value: id })

function refuseOverLink({ id, source }: Installed): void {
  if (source.kind === 'local') throw new Error(`plugin ${id} is linked from a folder on this computer; remove the link before installing it from GitHub`)
}
