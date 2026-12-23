import { useEffect, useMemo, useReducer, useRef } from 'react'
import type { FolderEntry, GitLetters } from '../../../../shared/files'
import { follow, live, RemoteError, useLive } from '../../../lib/ipc'
import { reuse } from '../../../lib/reuse'
import { joined } from '../kinds'

/** A line of the tree. */
export interface Row extends FolderEntry {
  path: string
  depth: number
  open: boolean
  /** git's letter; a folder has the one of what changed in it. */
  letter: string | null
}

interface Folder {
  entries: readonly FolderEntry[] | null
  error: RemoteError | null
  stop: () => void
}

/** The open folders with what is in them. Only those are read and watched, and each only once it is opened. */
class Folders {
  private readonly all = new Map<string, Folder>()
  constructor(private readonly root: string, private readonly changed: () => void) {}

  /** Follows these folders and no others. */
  follow(paths: ReadonlySet<string>): void {
    for (const [path, folder] of this.all) {
      if (paths.has(path)) continue
      folder.stop()
      this.all.delete(path)
    }
    for (const path of paths) if (!this.all.has(path)) this.start(path)
  }

  private start(path: string): void {
    const folder: Folder = { entries: null, error: null, stop: () => {} }
    this.all.set(path, folder)
    folder.stop = follow(live.files.folder, { root: this.root, path }, (update) => {
      if ('set' in update) Object.assign(folder, { entries: reuse(folder.entries, update.set), error: null })
      else if ('error' in update) Object.assign(folder, { entries: folder.entries ?? [], error: new RemoteError(update.error) })
      this.changed()
    })
  }

  entries(path: string): readonly FolderEntry[] | null {
    return this.all.get(path)?.entries ?? null
  }
  error(path: string): RemoteError | null {
    return this.all.get(path)?.error ?? null
  }
  stop(): void {
    this.follow(new Set())
  }
}

/** The most telling letter wins for a folder. */
const WEIGHT = 'URAMD!'

/** The letters of the folders changes are in. */
function lettersOfFolders(letters: GitLetters): Map<string, string> {
  const found = new Map<string, string>()
  for (const [path, letter] of Object.entries(letters)) {
    // An untracked folder is one itself.
    if (path.endsWith('/')) found.set(path.slice(0, -1), letter)
    for (let at = path.lastIndexOf('/', path.length - 2); at > 0; at = path.lastIndexOf('/', at - 1)) {
      const folder = path.slice(0, at)
      const before = found.get(folder)
      if (before && WEIGHT.indexOf(before) >= WEIGHT.indexOf(letter)) break
      found.set(folder, letter)
    }
  }
  return found
}

export interface Tree {
  /** Null until the project's own folder has been read. */
  rows: Row[] | null
  error: RemoteError | null
  /** What is in a folder that has been read. */
  names: (folder: string) => readonly FolderEntry[] | null
}

/** The rows of a project's tree. `hides`: without what git ignores. */
export function useTree(root: string, open: ReadonlySet<string>, hides: boolean): Tree {
  const [version, changed] = useReducer((n: number) => n + 1, 0)
  const folders = useRef<Folders>(null)
  const letters = useLive(live.files.letters, root)
  const inFolders = useMemo(() => lettersOfFolders(letters ?? {}), [letters])

  useEffect(() => {
    const made = new Folders(root, changed)
    folders.current = made
    return () => {
      folders.current = null
      made.stop()
    }
  }, [root])
  // A folder in a closed one is not followed.
  useEffect(() => folders.current!.follow(new Set(['', ...[...open].filter((path) => aboveOf(path).every((folder) => open.has(folder)))])), [root, open])

  return useMemo(() => {
    const source = folders.current
    const top = source?.entries('') ?? null
    const names = (folder: string): readonly FolderEntry[] | null => folders.current?.entries(folder) ?? null
    if (!source || !top) return { rows: null, error: source?.error('') ?? null, names }
    const rows: Row[] = []
    const add = (folder: string, entries: readonly FolderEntry[], depth: number, inside: string | null): void => {
      for (const entry of entries) {
        if (hides && entry.ignored) continue
        const path = joined(folder, entry.name)
        const isOpen = entry.dir && open.has(path)
        const letter = inside ?? letters?.[path] ?? inFolders.get(path) ?? null
        rows.push({ ...entry, path, depth, open: isOpen, letter })
        // All in an untracked folder is untracked.
        if (isOpen) add(path, source.entries(path) ?? [], depth + 1, inside ?? (letters?.[`${path}/`] ? 'U' : null))
      }
    }
    add('', top, 0, null)
    return { rows, error: source.error(''), names }
    // `version` stands for what is in the folders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, open, hides, letters, inFolders])
}

const aboveOf = (path: string): string[] => path.split('/').slice(0, -1).map((_part, i, all) => all.slice(0, i + 1).join('/'))
