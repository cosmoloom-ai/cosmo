/**
 * The manifest: the engineering rules agents follow, chosen by the kind of project. Optional: a workspace has none until the user picks a
 * preset. `.cosmo/manifest.json` holds the choices, `.cosmo/manifest.md` the text agents can read.
 *
 * A workspace may hold several projects, each some folders with their own presets. A file belongs to the project with the most specific
 * folder, everything else follows the rules of the workspace, and agents get only the rules of the projects their task touches.
 */

import fs from 'node:fs'
import { slug } from '../model'
import { escapeRegex } from '../regex'
import { type Store, replaceJson } from '../store'
import { bool, fields, list, mapOf, oneOf, str, strs } from '../util/fields'
import { Level, Preset, RENAMED, type Rule, libraryFor } from './catalog'
import { Platform } from './platform'
import { RULES } from './rules'

export { Group, Level, Preset, type Rule, rule } from './catalog'
export { Platform } from './platform'
export { RULES } from './rules'

export interface RuleChoice {
  enabled: boolean
  level: Level
  /** What the user adds to the rule for this project. */
  note: string
}

export const RuleChoice = {
  default: (): RuleChoice => ({ enabled: false, level: 'recommended', note: '' }),
  from: (raw: unknown): RuleChoice => {
    const f = fields(raw)
    return { enabled: bool(f.enabled, false), level: oneOf(f.level, Level.all(), 'recommended'), note: str(f.note, '') }
  },
}

/** Choices by rule code. */
type Rules = Map<string, RuleChoice>

/** The rules offered for some presets: on when one of them switches it on, at the strictest level they give it. */
function rulesFor(presets: readonly Preset[]): Rules {
  const chosen = presets.map(Preset.levels)
  return new Map(
    libraryFor(presets).map((rule) => {
      const levels = chosen.flatMap((c) => c.get(rule.code) ?? [])
      const level = levels.length ? (Level.all().find((l) => levels.includes(l)) as Level) : rule.level
      return [rule.code, { enabled: levels.length > 0, level, note: '' }]
    })
  )
}

/** Rules of a file: codes that were renamed brought up to date; a file written by hand may name presets only. */
function readRules(raw: unknown, presets: readonly Preset[]): Rules {
  const rules = mapOf(RuleChoice.from)(raw)
  for (const [old, code] of Object.entries(RENAMED)) {
    const choice = rules.get(old)
    if (choice && !rules.has(code)) rules.set(code, choice)
    rules.delete(old)
  }
  return rules.size || !presets.length ? rules : rulesFor(presets)
}

const readPresets = (raw: unknown): Preset[] => strs(raw).flatMap((id) => Preset.fromId(id) ?? [])

/** One project of the workspace. */
export interface Project {
  id: string
  name: string
  /** Folders from the workspace's root on (`apps/web`); a `/**` at the end means the same. */
  paths: string[]
  presets: Preset[]
  rules: Rules
  /** Free text agents get with this project's rules. */
  note: string
}

export const Project = {
  new: (name: string, path: string, presets: readonly Preset[], taken: readonly string[]): Project => ({
    id: freeId(slug(name), taken),
    name,
    paths: [folder(path)],
    presets: [...presets],
    rules: rulesFor(presets),
    note: '',
  }),
  from: (raw: unknown): Project => {
    const f = fields(raw)
    const presets = readPresets(f.presets)
    return { id: str(f.id, ''), name: str(f.name, ''), paths: strs(f.paths), presets, rules: readRules(f.rules, presets), note: str(f.note, '') }
  },
}

/** `base`, or `base-2`, `base-3`… when it is taken. */
export function freeId(base: string, taken: readonly string[]): string {
  let id = base
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`
  return id
}

/** Where rules apply: a project by its index, or null for the workspace itself. */
export type Scope = number | null

export interface Manifest {
  presets: Preset[]
  rules: Rules
  projects: Project[]
}

const INTRO =
  'Required rules are firm: ask the user before you deviate from one. Recommended rules are the default; deviate only with a reason you state in your report.\n'

export const Manifest = {
  default: (): Manifest => ({ presets: [], rules: new Map(), projects: [] }),

  fromPresets: (presets: readonly Preset[]): Manifest => ({ presets: [...presets], rules: rulesFor(presets), projects: [] }),

  from: (raw: unknown): Manifest => {
    const f = fields(raw)
    // Older files name one `preset`.
    const presets = readPresets([...strs(f.presets), f.preset])
    return { presets, rules: readRules(f.rules, presets), projects: list(f.projects, Project.from) }
  },

  /** Whether there is anything for agents to follow. */
  inUse: (m: Manifest): boolean => m.presets.length > 0 || m.projects.length > 0 || [...m.rules.values()].some((c) => c.enabled),

  scopePresets: (m: Manifest, scope: Scope): Preset[] => owner(m, scope).presets,

  choiceIn: (m: Manifest, scope: Scope, code: string): RuleChoice => owner(m, scope).rules.get(code) ?? RuleChoice.default(),

  setChoice: (m: Manifest, scope: Scope, code: string, choice: Partial<RuleChoice>): void => {
    owner(m, scope).rules.set(code, { ...Manifest.choiceIn(m, scope, code), ...choice })
  },

  /** Gives a scope other presets, and the rules of those. */
  setPresets: (m: Manifest, scope: Scope, presets: readonly Preset[]): void => {
    Object.assign(owner(m, scope), { presets: [...presets], rules: rulesFor(presets) })
  },

  /** The rules to choose from in a scope. */
  offered: (m: Manifest, scope: Scope): Rule[] => libraryFor(owner(m, scope).presets),

  activeCountIn: (m: Manifest, scope: Scope): number => inForce(m, scope).length,

  /** Rules in force in the workspace and all its projects. */
  activeCount: (m: Manifest): number => scopes(m).reduce<number>((n, scope) => n + inForce(m, scope).length, 0),

  /** The project of a file or folder: the one with the longest folder around it, the first of two. */
  projectFor: (m: Manifest, path: string): Scope => {
    const at = folder(path)
    let best: Scope = null
    let longest = 0
    for (const [i, project] of m.projects.entries()) {
      for (const base of project.paths.map(folder)) {
        if (base.length > longest && (at === base || at.startsWith(`${base}/`))) [best, longest] = [i, base.length]
      }
    }
    return best
  },

  /** The scopes a task touches: those of its paths and those whose folder or name its text mentions; all when nothing points anywhere. */
  scopesFor: (m: Manifest, text: string, paths: readonly string[]): Scope[] => {
    const hit = new Set(paths.map((p) => Manifest.projectFor(m, p)))
    const lower = text.slice(0, 20_000).toLowerCase()
    for (const [i, { name, paths: folders }] of m.projects.entries()) {
      const words = [...folders.map(folder).filter((w) => w.length >= 2), ...(name.trim().length >= 3 ? [name.trim()] : [])]
      if (!hit.has(i) && words.some((w) => mentions(lower, w.toLowerCase()))) hit.add(i)
    }
    const all = scopes(m)
    return hit.size ? all.filter((scope) => hit.has(scope)) : all
  },

  /** The platforms the workspace and its projects are built for. */
  platforms: (m: Manifest): Platform[] => platformsIn(m, scopes(m)),

  /** The whole manifest as Markdown. */
  toMarkdown: (m: Manifest): string => {
    const rules = scopes(m).map((scope) => scopeMarkdown(m, scope, '##')).join('')
    return `# Manifest\n\n${INTRO}${platformLine(Manifest.platforms(m))}${rules || '\nNo rules are set for this workspace.\n'}`
  },

  /** The rules for an agent's prompt, of the scopes its task touches only; null when none apply. */
  promptFor: (m: Manifest, text: string, paths: readonly string[]): string | null => {
    if (!Manifest.inUse(m)) return null
    const touched = Manifest.scopesFor(m, text, paths)
    const rules = touched.map((scope) => scopeMarkdown(m, scope, '###')).join('')
    if (!rules) return null
    return `## Manifest\n\n${INTRO}${platformLine(platformsIn(m, touched))}${rules}`
  },
}

/** What holds the presets and rules of a scope. */
const owner = (m: Manifest, scope: Scope): Manifest | Project => (scope === null ? m : (m.projects[scope] ?? m))

/** Every scope, the workspace last: its rules are for what is outside the projects. */
const scopes = (m: Manifest): Scope[] => [...m.projects.keys(), null]

/** The rules that are on, in library order. */
function inForce(m: Manifest, scope: Scope): { rule: Rule; choice: RuleChoice }[] {
  const { rules } = owner(m, scope)
  return RULES.flatMap((rule) => {
    const choice = rules.get(rule.code)
    return choice?.enabled ? [{ rule, choice }] : []
  })
}

function platformsIn(m: Manifest, touched: readonly Scope[]): Platform[] {
  const found = new Set(touched.flatMap((scope) => owner(m, scope).presets.flatMap((p) => Platform.of(p) ?? [])))
  return Platform.all().filter((p) => found.has(p))
}

function platformLine(platforms: readonly Platform[]): string {
  if (!platforms.length) return ''
  return `\nTarget platform: ${platforms.join(' + ')}. Design, describe and build screens, user flows and clients for this platform only; never for another unless the requirements name it.\n`
}

function scopeMarkdown(m: Manifest, scope: Scope, heading: string): string {
  const rules = inForce(m, scope)
  if (!rules.length) return ''
  const project = scope === null ? null : m.projects[scope]!
  const title = project ? `${project.name} (\`${project.paths.join('`, `')}\`)` : m.projects.length ? 'Everything outside the projects above' : 'Whole workspace'
  let md = `\n${heading} ${title}\n`
  if (project?.note.trim()) md += `\n${project.note.trim()}\n`
  for (const level of Level.all()) {
    const lines = rules.filter((r) => r.choice.level === level).map(({ rule, choice }) => {
      const note = choice.note.trim() ? ` Project note: ${choice.note.trim()}` : ''
      return `- **${rule.title}** (${rule.code}): ${rule.instructions}${note}\n`
    })
    if (lines.length) md += `\n${level === 'required' ? 'Required' : 'Recommended'}:\n${lines.join('')}`
  }
  return md
}

/** A folder as written by people: `./apps\web/**` is `apps/web`. */
const folder = (path: string): string => path.trim().replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/(\/|\/\*\*)+$/, '')

/** Whether a text names a word or path; `fw` is not in `fw-tools` or `.fw`. */
const mentions = (text: string, word: string): boolean =>
  text.includes(word) && new RegExp(`(?<![\\p{L}\\p{N}_.-])${escapeRegex(word)}(?![\\p{L}\\p{N}_-])`, 'u').test(text)

// ---- the file ----------------------------------------------------------------

const FILE = 'manifest.json'
const TEXT = 'manifest.md'

/** The workspace's manifest; an empty one when none was picked. */
export const load = (store: Store): Manifest => store.readJson(FILE, Manifest.from)

/** Saves the manifest. Throws, and writes nothing, when the one on disk cannot be read: what the caller has may then be the empty one. */
export function save(store: Store, manifest: Manifest): void {
  const sorted = <T extends { rules: Rules }>(o: T): T => ({ ...o, rules: new Map([...o.rules].sort(([a], [b]) => (a < b ? -1 : 1))) })
  replaceJson(store.path(FILE), { ...sorted(manifest), projects: manifest.projects.map(sorted) })
  store.writeText(TEXT, Manifest.toMarkdown(manifest))
}

/** Removes the manifest: agents work without rules. */
export function clear(store: Store): void {
  for (const file of [FILE, TEXT]) fs.rmSync(store.path(file), { force: true })
}

/** The manifest's part of an agent's prompt for a task; null when no rule applies. */
export const promptSection = (store: Store, task: string): string | null => Manifest.promptFor(load(store), task, [])
