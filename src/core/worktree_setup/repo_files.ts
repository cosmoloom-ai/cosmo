import fs from 'node:fs'
import path from 'node:path'
import { logWarn } from '../store'
import { fields, optStr } from '../util/fields'
import { reason } from '../util/paths'
import { parse as parseYaml, type Yaml } from '../yaml_lite'
import type { DefaultTab } from './config'

const FILE_LIMIT = 256 * 1024
const FIELD_LIMIT = 64 * 1024
const TAB_LIMIT = 256
const SHARED_LIMIT = 100
const INCLUDE_LIMIT = 1000

/** What a repository's own files set. */
export interface RepoSettings {
  setup: string | null
  archive: string | null
  tabs: DefaultTab[]
  shared: string[]
  include: string[]
}

const NOTHING: RepoSettings = { setup: null, archive: null, tabs: [], shared: [], include: [] }

type YamlMap = { [key: string]: Yaml }

const map = (value: Yaml | undefined): YamlMap => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {})
const items = (value: Yaml | undefined): Yaml[] => (Array.isArray(value) ? value : [])

/** A text that is not blank or oversized. */
const text = (value: Yaml | undefined): string | null => (typeof value === 'string' && Buffer.byteLength(value) <= FIELD_LIMIT && value.trim()) || null

/** Throws when the file is to be ignored. */
export function parseCosmoYaml(source: string): RepoSettings {
  if (Buffer.byteLength(source) > FILE_LIMIT) throw new Error('cosmo.yaml is larger than 256 KiB')
  const doc = parseYaml(source)
  if (doc === null) return NOTHING
  if (typeof doc !== 'object' || Array.isArray(doc)) throw new Error('cosmo.yaml must be a mapping')
  const scripts = map(doc.scripts)
  const tabs = items(doc.defaultTabs)
  const shared = items(map(doc.worktree).sharedDirectories).slice(0, SHARED_LIMIT)
  return {
    setup: text(scripts.setup),
    archive: text(scripts.archive),
    tabs: tabs.length > TAB_LIMIT ? [] : tabs.map((tab) => readTab(map(tab))).filter((tab) => tab.title || tab.command || tab.color),
    shared: unique(shared.flatMap((dir) => (typeof dir === 'string' ? (normalizeRel(dir) ?? []) : []))),
    include: []
  }
}

function readTab(tab: YamlMap): DefaultTab {
  const color = text(tab.color)
  return { title: text(tab.title) ?? '', command: text(tab.command) ?? '', color: color && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : null }
}

export const unique = (list: string[]): string[] => [...new Set(list)]

/** A path inside the repository in one form (`a/b`); null for anything that could leave the checkout or touch `.git`. */
export function normalizeRel(file: string): string | null {
  const rel = file.trim().replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  const absolute = rel.startsWith('/') || rel[1] === ':'
  return absolute || rel.split('/').some((part) => ['', '.', '..', '.git'].includes(part.toLowerCase())) ? null : rel
}

/** The entries of a `.worktreeinclude`; they are plain paths, so lines with patterns are left out. */
export function parseWorktreeinclude(source: string): string[] {
  const lines = source.split('\n').map((line) => line.trim())
  return unique(lines.filter((line) => line && !/^[#!]|[*?]/.test(line)).flatMap((line) => normalizeRel(line) ?? [])).slice(0, INCLUDE_LIMIT)
}

/** The text of a settings file of the checkout; null when there is none. Throws when it is too large. */
function readSmall(dir: string, name: string): string | null {
  const file = path.join(dir, name)
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile()) return null
  if (stat.size > FILE_LIMIT) throw new Error(`${name} is larger than 256 KiB`)
  return fs.readFileSync(file, 'utf8')
}

/** What `read` makes of a settings file; null, and a line in the log, when it is not usable. */
function readSettings<T>(dir: string, name: string, read: (source: string) => T): T | null {
  try {
    const source = readSmall(dir, name)
    return source === null ? null : read(source)
  } catch (e) {
    logWarn(`${name} in ${dir} ignored: ${reason(e)}`)
    return null
  }
}

function conductorScripts(source: string): Pick<RepoSettings, 'setup' | 'archive'> {
  const json = fields(JSON.parse(source))
  const scripts = json.scripts !== null && typeof json.scripts === 'object' ? (json.scripts as Record<string, unknown>) : {}
  const script = (name: string): string | null => optStr(scripts[name] ?? json[name])?.trim() || null
  return { setup: script('setup'), archive: script('archive') }
}

/** The settings in the files of the checkout `root`: `cosmo.yaml`, `.worktreeinclude` and the scripts of `conductor.json`. */
export function readRepoFiles(root: string): RepoSettings {
  const repo = readSettings(root, 'cosmo.yaml', parseCosmoYaml) ?? NOTHING
  const conductor = readSettings(root, 'conductor.json', conductorScripts)
  return {
    ...repo,
    setup: repo.setup ?? conductor?.setup ?? null,
    archive: repo.archive ?? conductor?.archive ?? null,
    include: readSettings(root, '.worktreeinclude', parseWorktreeinclude) ?? []
  }
}
