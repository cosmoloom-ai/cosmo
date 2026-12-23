import path from 'node:path'
import * as home from '../core/home'
import { reasonText } from '../core/i18n'
import * as catalog from '../core/plugin_catalog'
import * as plugins from '../core/plugins'
import { manifestFile, type PluginManifest, previewLines } from '../core/plugins/manifest'
import * as places from '../core/skill_places'
import * as skills from '../core/skills'
import type { Skill } from '../core/skills'
import { logWarn } from '../core/store'
import { Home, type Prepared, Source } from '../core/user_plugins'
import { Emitter } from '../core/util/emitter'
import { reason } from '../core/util/paths'
import type { PluginFrom, PluginInfo, PluginList, PluginPreview, SkillInfo, SkillPlan, SkillReport, SkillRow, SkillScope, SkillText, Switch } from '../shared/plugins'
import { text } from './text'
import type { OpenWorkspace, Workspaces } from './workspaces'

const about = ({ name, description, short }: Skill): SkillInfo => ({ name, description, short })
/** About as many as an agent counts: enough to see what is large and what is small. */
const tokensOf = (text: string): number => Math.ceil(text.length / 4)

/** The plugins and skills agents get: Cosmo's own, those the user installed, and those of each project. */
export class Plugins extends Emitter<{ change: void }> {
  /** The install the user is asked about, and the plan they look at: one of each at a time. */
  private prepared: { id: number; plugin: Prepared } | null = null
  private planned: { id: number; plan: places.Plan; root: string | null } | null = null
  private last = 0
  /** The project files are written one change after another. */
  private readonly writing = new Map<string, Promise<void>>()

  constructor(private readonly workspaces: Workspaces) {
    super()
  }

  // ---- what there is --------------------------------------------------------------

  /** Without a project only what is there for every one. */
  list(root: string | null): PluginList {
    const store = root ? this.workspaces.get(root).ws.store : null
    const switches = new plugins.Switches(store)
    const { version, origin, skills: ownSkills } = catalog.current()
    /** The project's own are on or off there; `usual`: when the user said nothing. */
    const switchOf = (kind: plugins.Switched, id: string, from: PluginFrom): Switch =>
      from === 'project' ? { on: switches.isOn(kind, id, kind === 'skills'), off_here: false } : { on: !switches.isOffEverywhere(kind, id), off_here: switches.chosenHere(kind, id) === false }
    const rows = (all: readonly Skill[], from: PluginFrom): SkillRow[] => all.map((skill) => ({
      ...about(skill), ...switchOf('skills', skill.name, from), tokens: { line: tokensOf(`- ${skill.name}: ${skill.short}\n`), text: tokensOf(skill.body) }
    }))
    const listed = plugins.load(store).map((plugin): PluginInfo => {
      const { manifest, built_in, dir } = plugin
      const from = built_in ? 'cosmo' : 'project'
      return {
        ...facts(manifest), from, ...switchOf('plugins', manifest.id, from), ...(!built_in && { on: plugin.enabled }), skills: rows(built_in ? ownSkills.filter(({ name }) => manifest.skills.includes(name)) : plugins.skillsOf(plugin), from),
        github: null, folder: dir && home.short(dir), file: dir && path.relative(root!, manifestFile(dir)!).replaceAll('\\', '/'), problem: null
      }
    })
    const installed = Home.user().list().map(({ entry, manifest, warnings }): PluginInfo => ({
      ...(manifest ? facts(manifest) : { description: '', commands: [] }), id: entry.id, name: manifest?.name ?? entry.name, version: entry.version, from: 'user', on: entry.enabled, off_here: false,
      skills: manifest ? rows(skills.readDirSkills(path.join(entry.root, 'skills'), { kind: 'plugin', value: entry.id }), 'user') : [],
      github: Source.githubLabel(entry.source), folder: entry.source.kind === 'local' ? home.short(entry.root) : null, file: null, problem: manifest ? null : warnings.map(reasonText).join(' ')
    }))
    const active = plugins.activeSkills(store)
    return {
      catalog: { version, updated: origin.kind === 'updated' }, plugins: [...listed, ...installed], skills: store ? rows(skills.workspace(store), 'project') : [],
      tokens: active.length > 0 ? tokensOf(skills.listing(active, (skill) => skills.Skill.pathHint(skill, root ?? ''))) : 0
    }
  }

  /** `plugin`: the one it came with; null for one written in the project. */
  skill(root: string | null, plugin: { id: string; from: PluginInfo['from'] } | null, name: string): SkillText {
    const store = root ? this.workspaces.get(root).ws.store : null
    const from = ((): Skill[] => {
      if (!plugin) return store ? skills.workspace(store) : []
      if (plugin.from === 'cosmo') return skills.builtIn()
      const dir = plugin.from === 'user' ? Home.user().find(plugin.id).root : store && plugins.load(store).find(({ manifest, built_in }) => !built_in && manifest.id === plugin.id)?.dir
      return dir ? skills.readDirSkills(path.join(dir, 'skills'), { kind: 'plugin', value: plugin.id }) : []
    })()
    const skill = from.find((one) => one.name === name)
    if (!skill) throw new Error(text('skills.gone', { name }))
    return {
      ...about(skill), body: skill.body, file: skill.dir && path.join(skill.dir, 'SKILL.md'),
      references: skill.references.flatMap((reference) => {
        const content = skills.reference(reference)
        return content === null ? [] : [{ name: reference, text: content, tokens: tokensOf(content) }]
      })
    }
  }

  // ---- on and off -----------------------------------------------------------------

  /** `here`: only in this project; null: in every one. A plugin that came with a project is switched there. */
  async setOn(here: string | null, { id, from }: { id: string; from: PluginFrom }, on: boolean): Promise<void> {
    if (from === 'user') Home.user().setEnabled(id, on)
    else return this.switch(here, 'plugins', [id], on)
    await this.changedEverywhere()
  }

  setSkillOn = (here: string | null, name: string, on: boolean): Promise<void> => this.switch(here, 'skills', [name], on)

  /** All of Cosmo's own at once, in every project. On also brings back single skills. */
  async setAllOn(on: boolean): Promise<void> {
    const { plugins: own, skills: ownSkills } = catalog.current()
    plugins.setOn(null, 'plugins', own.map(({ id }) => id), on)
    if (on) plugins.setOn(null, 'skills', ownSkills.map(({ name }) => name), true)
    await this.changedEverywhere()
  }

  private async switch(here: string | null, kind: plugins.Switched, ids: string[], on: boolean): Promise<void> {
    const open = here === null ? null : this.workspaces.get(here)
    plugins.setOn(open && open.ws.store, kind, ids, on)
    await (open ? this.changedIn(open) : this.changedEverywhere())
  }

  private async changedEverywhere(): Promise<void> {
    this.emit('change')
    await Promise.all(this.workspaces.all().map((open) => this.write(open)))
  }

  private async changedIn(open: OpenWorkspace): Promise<void> {
    this.emit('change')
    await this.write(open)
  }

  /** Brings the project's files in line with what is on now. */
  private write({ root, ws: { store } }: OpenWorkspace): Promise<void> {
    const next = (this.writing.get(root) ?? Promise.resolve()).catch(() => {}).then(() => skills.writeProjectFiles(store, root, plugins.activeSkills(store), 'present'))
    this.writing.set(root, next)
    return next
  }

  // ---- the user's own -------------------------------------------------------------

  async saveSkill(root: string, name: string, description: string, body: string): Promise<string> {
    const open = this.workspaces.get(root)
    const saved = skills.saveWorkspaceSkill(open.ws.store, name, description, body)
    await this.changedIn(open)
    return saved
  }

  async deleteSkill(root: string, name: string): Promise<void> {
    const open = this.workspaces.get(root)
    await skills.deleteWorkspaceSkill(open.ws.store, name)
    await this.changedIn(open)
  }

  /** A plugin of the project for the user to fill in; its id. */
  async create(root: string, name: string): Promise<string> {
    const open = this.workspaces.get(root)
    const id = plugins.scaffold(open.ws.store, name.trim())
    await this.changedIn(open)
    return id
  }

  // ---- installing -----------------------------------------------------------------

  /** Fetches `owner/repo[/folder]`, or checks a folder of this computer. Nothing is installed before `install`. */
  async prepare(from: string): Promise<PluginPreview> {
    const spec = from.trim()
    const isFolder = path.isAbsolute(spec) || /^[~.]/.test(spec)
    return this.show(isFolder ? await Home.user().prepareLink(spec.replace(/^~(?=$|[\\/])/, home.dir())) : await Home.user().prepareInstall(spec))
  }

  /** null: nothing new. */
  async prepareUpdate(id: string): Promise<PluginPreview | null> {
    const plugin = await Home.user().prepareUpdate(id)
    return plugin && this.show(plugin)
  }

  private async show(plugin: Prepared): Promise<PluginPreview> {
    await this.dropPrepared()
    const id = ++this.last
    this.prepared = { id, plugin }
    const { manifest, source, warnings, replaces } = plugin
    return {
      ...facts(manifest), id, how: plugin.isLink() ? 'link' : plugin.isUpdate() ? 'update' : 'install', skills: plugin.skills.map(about),
      github: Source.githubLabel(source), commit: source.resolved_commit, folder: plugin.isLink() ? home.short(plugin.root) : null, replaces: replaces && replaces.version, warnings: warnings.map(reasonText)
    }
  }

  async install(id: number): Promise<void> {
    if (this.prepared?.id !== id) throw new Error(text('plugins.look_again'))
    const { plugin } = this.prepared
    this.prepared = null
    await plugin.install()
    await this.changedEverywhere()
  }

  async cancel(id: number): Promise<void> {
    if (this.prepared?.id === id) await this.dropPrepared()
  }

  private async dropPrepared(): Promise<void> {
    const old = this.prepared
    this.prepared = null
    await old?.plugin.cancel()
  }

  async remove(id: string): Promise<void> {
    await Home.user().remove(id)
    await this.changedEverywhere()
  }

  /** Looks for a newer set of Cosmo's own plugins. Returns the version in use, and whether it is new. */
  async updateCatalog(): Promise<{ version: string; updated: boolean }> {
    const outcome = await catalog.update()
    if (outcome.kind === 'up_to_date') return { version: outcome.version, updated: false }
    await this.changedEverywhere()
    return { version: outcome.to, updated: true }
  }

  async resetCatalog(): Promise<string> {
    await catalog.reset()
    await this.changedEverywhere()
    return catalog.current().version
  }

  // ---- where agents find them -----------------------------------------------------

  async everywhere(): Promise<{ installed: boolean; updates: number }> {
    return { installed: places.globalInstalled(), updates: await places.globalUpdates(plugins.activeSkills(null)) }
  }

  /** What putting the skills that are on in place would do; nothing is written before `apply`. */
  async plan(root: string | null): Promise<SkillPlan> {
    const plan = root ? await places.plan('project', root, plugins.activeSkills(this.workspaces.get(root).ws.store), 'install') : await places.planGlobal('install', plugins.activeSkills(null))
    const id = ++this.last
    this.planned = { id, plan, root }
    const scope: SkillScope = root ? 'project' : 'global'
    return {
      id, scope, pending: places.Plan.pending(plan),
      places: plan.destinations.map((destination) => {
        const ops = places.Plan.at(plan, destination)
        return {
          folder: root ? path.relative(root, destination.root) : home.short(destination.root), agents: destination.agents, same: ops.filter(({ action }) => action === 'no_change').length,
          changes: ops.flatMap(({ skill, path: at, action }) => (action === 'no_change' ? [] : [{ skill, path: at, action }]))
        }
      })
    }
  }

  /** `replace`: the places left alone that the user wants replaced; what is there goes into a backup. */
  async apply(id: number, replace: readonly string[]): Promise<SkillReport> {
    if (this.planned?.id !== id) throw new Error(text('plugins.look_again'))
    const { plan, root } = this.planned
    this.planned = null
    if (root) {
      const { store } = this.workspaces.get(root).ws
      await skills.writeProjectFiles(store, root, plugins.activeSkills(store))
    }
    try {
      return summary(await places.apply(plan, new Set(replace)))
    } finally {
      this.emit('change')
    }
  }

  async uninstallEverywhere(): Promise<SkillReport> {
    const report = await places.uninstallGlobal()
    this.emit('change')
    return summary(report)
  }

  async close(): Promise<void> {
    await this.dropPrepared().catch((e: unknown) => logWarn(`a prepared plugin stays until the next start: ${reason(e)}`))
  }

  /** The files of a project that change what `list` says. */
  static concerns = (ids: readonly string[]): boolean => ids.length === 0 || ids.some((file) => /^\.cosmo\/(skills|plugins)/.test(file))
}

const facts = (manifest: PluginManifest) => ({ id: manifest.id, name: manifest.name, description: manifest.description, version: manifest.version, commands: previewLines(manifest) })

const summary = ({ written, linked, removed, kept, backed_up, changed_since_review }: places.Report): SkillReport => ({ written, linked, removed, kept: kept.length, backed_up: backed_up.length, changed_since: changed_since_review.length })
