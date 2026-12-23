import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { bundled, Catalog, CatalogHome, current, isBuiltInId, reset, update } from '../../src/core/plugin_catalog'
import { Skill } from '../../src/core/skills'
import { commit, git } from './util/repo'
import { useTemp } from './util/temp'

const { at, read } = useTemp()
const PLUGINS = path.join(import.meta.dirname, '../../resources/plugins')

type Files = Map<string, string>

/** The bundled catalog's files, to change for a test. */
const bundledFiles = (): Files =>
  new Map(
    fs
      .readdirSync(PLUGINS, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(md|toml)$/.test(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [path.relative(PLUGINS, file).replaceAll('\\', '/'), read(file).replaceAll('\r\n', '\n')]),
  )

const change = (files: Files, name: string, edit: (text: string) => string): Files => files.set(name, edit(files.get(name)!))
const version = (files: Files, to: string): Files => change(files, 'catalog.toml', (text) => text.replace(`version = "${bundled().version}"`, `version = "${to}"`))
const parsed = (files: Files) => Catalog.parse(files, { kind: 'bundled' })

/** A local repository that holds `files`, and its address. */
function repository(name: string, files: Files): string {
  const dir = at(name)
  fs.mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  commit(dir, 'catalog', Object.fromEntries(files))
  return pathToFileURL(dir).href
}

const home = (url: string) => new CatalogHome(at('catalog'), url)
const leftovers = () => fs.readdirSync(at('catalog', 'tmp'))

describe('the catalog that ships with the app', () => {
  it('has every plugin and skill', () => {
    const catalog = bundled()
    expect(catalog.plugins.map((p) => p.id)).toEqual(['cosmo-core', 'orchestration', 'design-flow', 'uml-studio', 'ui-design', 'api-contracts', 'standards-guard', 'git-flow', 'linear', 'devices', 'plugin-studio'])
    expect(catalog.skills).toHaveLength(27)
    const uml = catalog.skills.find((s) => s.name === 'cosmo-uml')!
    expect(uml).toMatchObject({ references: ['diagram-format', 'diagram-uml', 'diagram-selection'], description: expect.stringMatching(/^Create and update UML diagrams/), body: expect.stringMatching(/^# cosmo-uml/) })
    expect(catalog.references.get('diagram-format')).toBeTruthy()
    expect([isBuiltInId('uml-studio'), isBuiltInId('other')]).toEqual([true, false])
  })

  it('has front matter every agent’s YAML reader takes, as shipped and as Cosmo writes it', () => {
    const front = (text: string) => parse(/^---\n([^]*?)\n---/.exec(text)![1]!) as Record<string, unknown>
    const files = [...bundledFiles()].filter(([name]) => name.endsWith('/SKILL.md'))
    expect(files).toHaveLength(bundled().skills.length)
    for (const [name, text] of files) {
      const skill = bundled().skills.find((s) => name.endsWith(`/skills/${s.name}/SKILL.md`))!
      expect(front(text), name).toMatchObject({ name: skill.name, description: skill.description })
      expect(front(Skill.toMarkdown(skill)), name).toMatchObject({ name: skill.name, description: skill.description })
    }
  })
})

describe('a catalog that does not fit together is refused', () => {
  const without = (name: string) => {
    const files = bundledFiles()
    files.delete(name)
    return files
  }
  const manifest = 'ui-design/cosmo-plugin.toml'
  it.each([
    ['a missing skill', () => without('ui-design/skills/cosmo-ux/SKILL.md'), 'cosmo-ux/SKILL.md missing'],
    ['a missing reference', () => without('references/ux-screens.md'), 'ux-screens'],
    // An update shows no preview, so it may bring nothing that runs.
    ['a hook', () => change(bundledFiles(), manifest, (text) => `${text}\n[[hooks]]\nevent = "task_done"\ncommand = "echo hi"\n`), 'skills only'],
    ['a skill named `..`', () => change(bundledFiles(), manifest, (text) => text.replace('"cosmo-ux"', '".."')).set('ui-design/skills/../SKILL.md', '---\nname: ..\ndescription: d\n---\n'), "can't name a skill"],
  ])('%s', (_, files, message) => {
    expect(() => parsed(files())).toThrow(message)
  })
})

describe('an update', () => {
  it('is used only when it is newer, and a reset goes back', async () => {
    expect(await home(repository('same', bundledFiles())).update()).toEqual({ kind: 'up_to_date', version: bundled().version })
    expect(home('').pick()).toBe(bundled())

    const newer = home(repository('newer', change(version(bundledFiles(), '99.0.0'), 'cosmo-core/skills/cosmo-protocol/SKILL.md', (text) => `${text}\nAn updated line.\n`)))
    expect(await newer.update()).toEqual({ kind: 'updated', from: bundled().version, to: '99.0.0' })
    const picked = newer.pick()
    expect(picked).toMatchObject({ version: '99.0.0', origin: { kind: 'updated' } })
    expect(picked.skills.find((s) => s.name === 'cosmo-protocol')!.body).toContain('An updated line.')
    expect(leftovers()).toEqual([])
    expect(await newer.update()).toEqual({ kind: 'up_to_date', version: '99.0.0' })
    expect(leftovers()).toEqual([])

    await newer.reset()
    expect(newer.pick()).toBe(bundled())
  })

  it.each([
    ['needs a newer Cosmo', () => change(version(bundledFiles(), '99.0.0'), 'catalog.toml', (text) => text.replace(/min_cosmo_version = .*/, 'min_cosmo_version = "999.0.0"')), 'requires Cosmo 999.0.0'],
    ['is broken', () => (version(bundledFiles(), '99.0.0').delete('devices/cosmo-plugin.toml'), new Map([['catalog.toml', 'version = "99.0.0"\nplugins = ["devices"]\n']])), 'not valid'],
  ])('that %s changes nothing', async (_, files, message) => {
    const broken = home(repository('repo', files()))
    await expect(broken.update()).rejects.toThrow(message)
    expect(broken.pick()).toBe(bundled())
    expect(leftovers()).toEqual([])
  })

  it('that cannot be fetched says why', async () => {
    await expect(home(pathToFileURL(at('nowhere')).href).update()).rejects.toThrow(/could not fetch .*nowhere/)
  })

  it('counts at once in the app', async () => {
    process.env.COSMO_PLUGINS_REPO = repository('newer', version(bundledFiles(), '99.0.0'))
    try {
      await update()
      expect(current().version).toBe('99.0.0')
      await reset()
      expect(current()).toBe(bundled())
    } finally {
      delete process.env.COSMO_PLUGINS_REPO
    }
  })
})
