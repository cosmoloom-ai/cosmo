import { readdirSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { configDir } from './config/dir'
import { checkMinVersion, PluginManifest } from './plugins/manifest'
import { resource } from './resources_dir'
import { Skill, validName } from './skills/skill'
import { logWarn, readJson, replaceJson } from './store'
import { fetchCheckout } from './user_plugins/fetch'
import { fields, list, optStr, str } from './util/fields'
import { reason } from './util/paths'
import { compareVersions } from './version'

/**
 * Cosmo's own plugins, from the `cosmo-plugins` repository:
 *
 * ```text
 * catalog.toml                     version, min_cosmo_version, plugin order
 * references/<name>.md             reference files several skills share
 * <plugin>/cosmo-plugin.toml       the plugin's manifest (skills only)
 * <plugin>/skills/<skill>/SKILL.md name, description, references; the playbook
 * ```
 *
 * The app ships with a copy, so they work offline and on first start. `update` fetches the repository's latest commit; when its catalog is
 * valid, fits this Cosmo and is newer, it is kept in Cosmo's settings folder (`plugins/catalog/<commit>/`, `plugins/catalog/current.json`)
 * and used from then on, until a Cosmo ships with a newer one.
 *
 * An update is fetched without an install preview, so a catalog may hold skills only: a manifest with anything to run is refused.
 */

const REPO = 'https://github.com/cosmoloom-ai/cosmo-plugins'

/** `bundled`: the copy the app ships with; `updated`: fetched from the repository. */
export type Origin = { kind: 'bundled' } | { kind: 'updated'; commit: string }

export interface Catalog {
  version: string
  min_cosmo_version: string | null
  origin: Origin
  /** In the order `catalog.toml` lists them. */
  plugins: PluginManifest[]
  /** Every skill of every plugin. */
  skills: Skill[]
  /** The shared reference files, by name. */
  references: Map<string, string>
}

export const Catalog = {
  /** A catalog from its files (path inside it → text). Throws when anything in it is missing or does not fit together. */
  parse(files: ReadonlyMap<string, string>, origin: Origin): Catalog {
    const file = (name: string): string => {
      const text = files.get(name)
      if (text === undefined) throw new Error(`${name} missing`)
      return text
    }
    const index = readToml('catalog.toml', file('catalog.toml'), (raw) => {
      const f = fields(raw)
      return { version: str(f.version).trim(), min_cosmo_version: optStr(f.min_cosmo_version), ids: list(f.plugins, (id) => str(id)) }
    })
    if (!index.version) throw new Error('catalog.toml has no version')
    const references = new Map([...files].flatMap(([name, text]) => (/^references\/[^/]+\.md$/.test(name) ? [[name.slice('references/'.length, -'.md'.length), text] as const] : [])))

    const skills = new Map<string, Skill>()
    const plugins = index.ids.map((id) => {
      const manifest = readManifest(id, file(`${id}/cosmo-plugin.toml`))
      for (const name of manifest.skills) {
        // It becomes a folder in every workspace.
        if (!validName(name)) throw new Error(`${id}/cosmo-plugin.toml: \`${name}\` can't name a skill (lowercase letters, digits, \`.\`, \`_\`, \`-\`)`)
        if (skills.has(name)) throw new Error(`the skill \`${name}\` is in two plugins`)
        skills.set(name, readSkill(`${id}/skills/${name}/SKILL.md`, name, file, references))
      }
      return manifest
    })
    return { version: index.version, min_cosmo_version: index.min_cosmo_version, origin, plugins, skills: [...skills.values()], references }
  },

  /** A catalog from a folder (a checkout of the repository). */
  fromDir: (dir: string, origin: Origin): Catalog => Catalog.parse(readTree(dir), origin),
}

function readToml<T>(name: string, text: string, read: (raw: unknown) => T): T {
  try {
    return read(parseToml(text))
  } catch (e) {
    throw new Error(`${name} is not valid: ${reason(e)}`)
  }
}

function readManifest(id: string, text: string): PluginManifest {
  const name = `${id}/cosmo-plugin.toml`
  const manifest = readToml(name, text, PluginManifest.from)
  manifest.id ||= id
  if (manifest.id !== id) throw new Error(`${name} has id \`${manifest.id}\`, not \`${id}\``)
  const { hooks, build, startup, actions, panes, link_handlers } = manifest
  if ([hooks, build, startup, actions, panes, link_handlers].some((part) => part.length)) throw new Error(`${name}: catalog plugins carry skills only (no commands)`)
  return manifest
}

function readSkill(name: string, wanted: string, file: (name: string) => string, references: ReadonlyMap<string, string>): Skill {
  const skill = Skill.parse(file(name), { kind: 'built_in' }, wanted)
  if (skill.name !== wanted || !skill.description) throw new Error(`${name} needs \`name: ${wanted}\` and a description`)
  const missing = skill.references.find((reference) => !references.has(reference))
  if (missing) throw new Error(`${name} names the reference \`${missing}\`, which is not in references/`)
  return skill
}

/** The `.md` and `.toml` files under `dir`. */
function readTree(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  const walk = (inside: string): void => {
    for (const entry of readdirSync(path.join(dir, inside), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const name = inside + entry.name
      if (entry.isDirectory()) walk(`${name}/`)
      else if (entry.isFile() && /\.(md|toml)$/.test(name)) files.set(name, readFileSync(path.join(dir, name), 'utf8').replaceAll('\r\n', '\n'))
    }
  }
  walk('')
  return files
}

// ---- the catalog in use -----------------------------------------------------------

let shipped: Catalog | null = null
let inUse: Catalog | null = null

/** The catalog the app ships with. */
export const bundled = (): Catalog => (shipped ??= Catalog.fromDir(resource('plugins'), { kind: 'bundled' }))

/** The catalog in use: an update that is newer than the one the app ships with, else that one. */
export const current = (): Catalog => (inUse ??= CatalogHome.user().pick())

/** Is `id` one of Cosmo's own plugins? */
export const isBuiltInId = (id: string): boolean => current().plugins.some((plugin) => plugin.id === id)

/** What an update did. */
export type Outcome = { kind: 'up_to_date'; version: string } | { kind: 'updated'; from: string; to: string }

/** `current.json`: the fetched catalog in use. */
const Pointer = {
  from(raw: unknown): { commit: string; version: string } {
    const f = fields(raw)
    return { commit: str(f.commit, ''), version: str(f.version, '') }
  },
}

/** Where fetched catalogs are kept, and the repository they come from. */
export class CatalogHome {
  constructor(
    private readonly dir: string,
    private readonly repo: string,
  ) {}

  /** In Cosmo's settings folder; `COSMO_PLUGINS_REPO` names another repository (a fork, or a local one to try changes). */
  static user = (): CatalogHome => new CatalogHome(path.join(configDir(), 'plugins', 'catalog'), process.env.COSMO_PLUGINS_REPO?.trim() || REPO)

  /** The catalog to use. */
  pick(): Catalog {
    const fetched = this.updated()
    return fetched && compareVersions(fetched.version, bundled().version) > 0 ? fetched : bundled()
  }

  /** The fetched catalog, when one is kept and it still fits this Cosmo. */
  private updated(): Catalog | null {
    const { commit } = readJson(this.pointerFile(), Pointer.from)
    if (!/^\w+$/.test(commit)) return null
    try {
      return this.checked(path.join(this.dir, commit), commit)
    } catch (e) {
      logWarn(`the fetched plugins catalog is not used: ${reason(e)}`)
      return null
    }
  }

  private checked(dir: string, commit: string): Catalog {
    const catalog = Catalog.fromDir(dir, { kind: 'updated', commit })
    checkMinVersion(catalog.min_cosmo_version)
    return catalog
  }

  private pointerFile = (): string => path.join(this.dir, 'current.json')

  /** Fetch the repository's catalog and use it when it is newer than the one in use. One that is not valid or needs a newer Cosmo is an error and changes nothing. */
  async update(): Promise<Outcome> {
    const now = this.pick()
    const tmp = path.join(this.dir, 'tmp')
    await fs.mkdir(tmp, { recursive: true })
    const stage = await fs.mkdtemp(path.join(tmp, 'fetch-'))
    try {
      const commit = await fetchCheckout(this.repo, null, stage).catch((e: unknown) => {
        throw new Error(`could not fetch ${this.repo}: ${reason(e)}`)
      })
      const { version } = this.fetched(stage, commit)
      if (compareVersions(version, now.version) <= 0) return { kind: 'up_to_date', version: now.version }
      await fs.rm(path.join(stage, '.git'), { recursive: true, force: true })
      const kept = path.join(this.dir, commit)
      await fs.rm(kept, { recursive: true, force: true })
      await fs.rename(stage, kept)
      replaceJson(this.pointerFile(), { commit, version })
      await this.removeOthers(commit)
      return { kind: 'updated', from: now.version, to: version }
    } finally {
      await fs.rm(stage, { recursive: true, force: true })
    }
  }

  private fetched(stage: string, commit: string): Catalog {
    try {
      return this.checked(stage, commit)
    } catch (e) {
      throw new Error(`the fetched catalog is not valid: ${reason(e)}`)
    }
  }

  private async removeOthers(commit: string): Promise<void> {
    const entries = await fs.readdir(this.dir, { withFileTypes: true })
    const old = entries.filter((entry) => entry.isDirectory() && entry.name !== commit && entry.name !== 'tmp')
    await Promise.all(old.map((entry) => fs.rm(path.join(this.dir, entry.name), { recursive: true, force: true })))
  }

  /** Go back to the catalog the app ships with. */
  reset = (): Promise<void> => fs.rm(this.dir, { recursive: true, force: true })
}

/** Update from the repository and use the result at once. */
export async function update(): Promise<Outcome> {
  const outcome = await CatalogHome.user().update()
  inUse = null
  return outcome
}

/** Back to the catalog the app ships with. */
export async function reset(): Promise<void> {
  await CatalogHome.user().reset()
  inUse = null
}
