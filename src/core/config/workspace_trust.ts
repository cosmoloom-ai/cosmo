import fs from 'node:fs'
import path from 'node:path'
import { readJson, updateJson } from '../store'
import { Emitter } from '../util/emitter'
import { fields, strs } from '../util/fields'
import { FileCache } from '../util/file_cache'
import { removeWhere } from '../util/lists'
import { canonical, comparable } from '../util/paths'
import { configDir } from './dir'

/**
 * The workspaces whose code the user trusts, kept in Cosmo's own settings folder, never in a repository. Until then the
 * scripts and hooks that come with a repository do not run, git starts only when asked, and agents ask by themselves
 * whether to trust the folder. Trust covers the folder, what is in it and its linked worktrees.
 */
interface TrustList {
  trusted: string[]
}

const file = (): string => path.join(configDir(), 'workspace-trust.json')
const read = (raw: unknown): TrustList => ({ trusted: strs(fields(raw).trusted) })

const changes = new Emitter<{ change: void }>()
/** Called whenever trust is given or taken back here: views showing git information read again, or clear it. */
export const onChange = (listener: () => void): (() => void) => changes.on('change', listener)

/** One text per real folder, to compare with. */
export const key = (folder: string): string => comparable(canonical(folder))

// Every git start asks, so the list is read again only when the file changed.
const listed = new FileCache<ReadonlyMap<string, string>>((f) => new Map(readJson(f, read).trusted.map((folder) => [key(folder), folder])), new Map())

/** The trusted folders, as they were trusted. */
export const entries = (): string[] => readJson(file(), read).trusted

/** Is this workspace root trusted? */
export const isTrusted = (root: string): boolean => listed.get(file()).has(key(root))

/** Does `folder` lie in a trusted workspace? `extra` are places that stand for it: a linked worktree's main repository. */
export function covers(folder: string, extra: readonly string[] = []): boolean {
  const trusted = listed.get(file())
  if (trusted.size === 0) return false
  return [folder, ...extra].some((place) => {
    for (let at = key(place); at; at = at.slice(0, at.lastIndexOf('/'))) if (trusted.has(at)) return true
    return false
  })
}

/** The trusted folders inside `folder`. */
export function trustedIn(folder: string): string[] {
  const above = `${key(folder)}/`
  return [...listed.get(file())].filter(([at]) => at.startsWith(above)).map(([, path]) => path)
}

/** Trust a workspace root, or take the trust back. */
export function setTrusted(root: string, trusted: boolean): void {
  const k = key(root)
  updateJson(file(), read, (list) => {
    removeWhere(list.trusted, (p) => key(p) === k)
    if (trusted) list.trusted.push(fs.existsSync(root) ? fs.realpathSync.native(root) : root)
  })
  listed.forget()
  changes.emit('change')
}
