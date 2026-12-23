/**
 * Sparse-checkout presets: named lists of folders a worktree of a repository checks out (git's cone mode), so that a large monorepo
 * can be worked on in part. They are kept per repository in Cosmo's settings folder; `cosmo sparse` edits and applies them.
 */
import path from 'node:path'
import { configDir } from './config/dir'
import { linesOf, readBounded } from './git'
import { run } from './git_ops'
import { t, tf } from './i18n'
import { newId, now } from './model'
import { readJson, updateJson } from './store'
import { fields, listOf, mapOf, num, str, strs } from './util/fields'
import { removeWhere } from './util/lists'
import { comparable } from './util/paths'

/** Longest preset name, in characters. */
export const NAME_LIMIT = 64

export interface Preset {
  id: string
  name: string
  directories: string[]
  created_at: number
  updated_at: number
}

export const Preset = {
  from(raw: unknown): Preset {
    const f = fields(raw)
    return { id: str(f.id), name: str(f.name), directories: strs(f.directories), created_at: num(f.created_at, 0), updated_at: num(f.updated_at, 0) }
  }
}

/** Every repository's presets, by its folder. */
type Shelf = Map<string, Preset[]>

const file = (): string => path.join(configDir(), 'sparse-presets.json')
const read = mapOf(listOf(Preset.from))

/** Change the presets of one repository. All share the file: the app and `cosmo sparse` must not lose each other's. */
function update<R>(repo: string, change: (presets: Preset[]) => R): R {
  return updateJson(file(), read, (shelf: Shelf) => {
    const key = comparable(repo)
    const presets = shelf.get(key) ?? []
    const result = change(presets)
    if (presets.length) shelf.set(key, presets)
    else shelf.delete(key)
    return result
  })
}

/** The folders typed for a preset, one per line: relative to the repository, with slashes either way. */
export function readDirectories(text: string): string[] {
  const folders = new Set<string>()
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const parts = line.split(/[/\\]+/).filter((part) => part && part !== '.')
    if (/^([/\\]|[a-z]:)/i.test(line) || parts.includes('..') || !parts.length) throw new Error(t('sparse.relative'))
    folders.add(parts.join('/'))
  }
  if (!folders.size) throw new Error(t('sparse.directory_required'))
  return [...folders]
}

/** `name` as it may be saved: not empty, not too long, and no other preset's (in any case). */
function validName(name: string, others: Preset[]): string {
  const wanted = name.trim()
  if (!wanted) throw new Error(t('sparse.name_required'))
  if ([...wanted].length > NAME_LIMIT) throw new Error(tf('sparse.name_long', { max: NAME_LIMIT }))
  const taken = others.find((p) => sameName(p.name, wanted))
  if (taken) throw new Error(tf('sparse.name_exists', { name: taken.name }))
  return wanted
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** The presets of a repository. */
export const list = (repo: string): Preset[] => readJson(file(), read).get(comparable(repo)) ?? []

/** Save a preset: a new one, or the one with `id`. Returns it as saved. */
export function save(repo: string, id: string | null, name: string, directoriesText: string): Preset {
  const directories = readDirectories(directoriesText)
  return update(repo, (presets) => {
    const valid = validName(name, presets.filter((p) => p.id !== id))
    const time = now()
    const existing = presets.find((p) => p.id === id)
    if (existing) return Object.assign(existing, { name: valid, directories, updated_at: time })
    const added: Preset = { id: newId('sparse'), name: valid, directories, created_at: time, updated_at: time }
    presets.push(added)
    return added
  })
}

export function delete_(repo: string, id: string): void {
  update(repo, (presets) => removeWhere(presets, (p) => p.id === id))
}

/** A preset by id, or by name in any case. */
export function find(repo: string, idOrName: string): Preset | null {
  const wanted = idOrName.trim()
  const presets = list(repo)
  return presets.find((p) => p.id === wanted) ?? presets.find((p) => sameName(p.name, wanted)) ?? null
}

/** Check out only `directories` in a worktree. */
export async function apply(worktree: string, directories: string[]): Promise<void> {
  if (!directories.length) throw new Error(t('sparse.directory_required'))
  // Since git 2.35, `set` turns sparse checkout on by itself; before, `init` must come first.
  await run(worktree, ['sparse-checkout', 'set', '--cone', '--', ...directories]).catch(async () => {
    await run(worktree, ['sparse-checkout', 'init', '--cone'])
    await run(worktree, ['sparse-checkout', 'set', '--', ...directories])
  })
}

/** The folders a sparse worktree checks out; null when it checks out everything. */
export async function current(worktree: string): Promise<string[] | null> {
  const enabled = await readBounded(worktree, ['config', '--bool', 'core.sparseCheckout']).catch(() => '')
  if (enabled.trim() !== 'true') return null
  return readBounded(worktree, ['sparse-checkout', 'list']).then(linesOf, () => null)
}

/** Check out everything again. */
export async function disable(worktree: string): Promise<void> {
  await run(worktree, ['sparse-checkout', 'disable'])
}
