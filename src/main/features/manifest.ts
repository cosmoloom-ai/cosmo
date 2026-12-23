import { existsSync } from 'node:fs'
import path from 'node:path'
import * as manifest from '../../core/manifest'
import { Manifest, Project, type Preset, type Scope } from '../../core/manifest'
import { detect } from '../../core/manifest/scan'
import { standing } from '../../core/orchestrator'
import * as plugins from '../../core/plugins'
import * as skills from '../../core/skills'
import { hasManagedBlock } from '../../core/store'
import type { FoundProject, ManifestInfo, ManifestScope, RuleChoice, Told } from '../../shared/manifest'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** The files the coding agents read by themselves. */
const AGENT_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']
/** Paths a change of which can change what agents are told. */
const TOLD = /^(\.cosmo|CLAUDE\.md|AGENTS\.md|GEMINI\.md)(\/|$)/

/** The rules of the project for its agents, and everything else agents are told before their task. */
export const manifestFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store

  const change = <T>(root: string, edit: (m: Manifest) => T): T => {
    const m = manifest.load(storeOf(root))
    const result = edit(m)
    manifest.save(storeOf(root), m)
    app.workspaces.get(root).ws.events.bump('design', ['.cosmo/manifest.json'])
    return result
  }
  const scopeOf = (m: Manifest, id: string | null): Scope => {
    if (id === null) return null
    const at = m.projects.findIndex((project) => project.id === id)
    if (at < 0) throw new Error(text('manifest.gone'))
    return at
  }
  const follow = (what: RegExp) => (root: string, changed: () => void): (() => void) =>
    app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => {
      if (domain === 'memory' || (domain === 'design' && (!ids.length || ids.some((id) => what.test(id))))) changed()
    })

  return {
    call: {
      /** Chooses the kinds of project, which switches their rules on. The rules of before come back, for Undo. */
      setPresets: (root: string, scope: string | null, presets: Preset[]): string => {
        const before = JSON.stringify(json(manifest.load(storeOf(root))))
        change(root, (m) => Manifest.setPresets(m, scopeOf(m, scope), presets))
        return before
      },
      setRule: (root: string, scope: string | null, code: string, choice: Partial<RuleChoice>): void => change(root, (m) => Manifest.setChoice(m, scopeOf(m, scope), code, choice)),
      /** Projects in the workspace that have no rules of their own yet. */
      async find(root: string): Promise<FoundProject[]> {
        const { projects } = manifest.load(storeOf(root))
        const taken = projects.flatMap(({ paths }) => paths.map((one) => one.replace(/\/\*\*$/, '')))
        return (await detect(root, (folder) => taken.includes(folder))).projects
      },
      /** Gives folders rules of their own; the ids of the new projects. */
      addProjects: (root: string, found: Pick<FoundProject, 'name' | 'path' | 'presets'>[]): string[] => change(root, (m) => found.map(({ name, path: folder, presets }) => {
        const project = Project.new(name, folder, presets, m.projects.map(({ id }) => id))
        m.projects.push(project)
        return project.id
      })),
      editProject: (root: string, id: string, { name, paths, note }: Partial<Pick<ManifestScope, 'name' | 'paths' | 'note'>>): void => change(root, (m) => {
        const project = m.projects[scopeOf(m, id)!]!
        Object.assign(project, { ...(name?.trim() && { name: name.trim() }), ...(paths && { paths: paths.map((one) => one.trim()).filter(Boolean) }), ...(note !== undefined && { note }) })
      }),
      removeProject: (root: string, id: string): string => {
        const before = JSON.stringify(json(manifest.load(storeOf(root))))
        change(root, (m) => void m.projects.splice(scopeOf(m, id)!, 1))
        return before
      },
      /** Agents work without rules again; what there was comes back, for Undo. */
      clear(root: string): string {
        const before = JSON.stringify(json(manifest.load(storeOf(root))))
        manifest.clear(storeOf(root))
        app.workspaces.get(root).ws.events.bump('design', ['.cosmo/manifest.json'])
        return before
      },
      restore(root: string, before: string): void {
        manifest.save(storeOf(root), Manifest.from(JSON.parse(before)))
        app.workspaces.get(root).ws.events.bump('design', ['.cosmo/manifest.json'])
      },
      /** Points the files agents read by themselves at the memory, the manifest and the skills. What else is in them stays. */
      async link(root: string): Promise<void> {
        const store = storeOf(root)
        await skills.writeProjectFiles(store, root, plugins.activeSkills(store))
        app.workspaces.get(root).ws.events.bump('design', AGENT_FILES)
      }
    },
    live: {
      info: snapshot<string, ManifestInfo>((root) => {
        const m = manifest.load(storeOf(root))
        const scopes = [null, ...m.projects].map((project): ManifestScope => {
          const { presets, rules } = project ?? m
          return { id: project?.id ?? null, name: project?.name ?? '', paths: project?.paths ?? [], note: project?.note ?? '', presets, rules: Object.fromEntries(rules) }
        })
        return { in_use: Manifest.inUse(m), scopes, platforms: Manifest.platforms(m) }
      }, follow(/^\.cosmo\/(manifest\.json)?$|^\.cosmo$/)),
      /** What an agent would be told now, for a task in these words. */
      told: snapshot<{ root: string; task: string }, Told>(({ root, task }) => ({
        parts: standing(app.workspaces.get(root).ws, { instructions: '', task }),
        files: AGENT_FILES.map((name) => {
          const file = path.join(root, name)
          const there = existsSync(file)
          return { name, there, linked: there && hasManagedBlock(file) }
        })
      }), ({ root }, changed) => follow(TOLD)(root, changed))
    }
  }
}

const json = (m: Manifest): unknown => ({ ...m, rules: Object.fromEntries(m.rules), projects: m.projects.map((project) => ({ ...project, rules: Object.fromEntries(project.rules) })) })
