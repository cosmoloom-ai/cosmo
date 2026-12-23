import fsp from 'node:fs/promises'
import path from 'node:path'
import * as home from '../home'
import { mapLimit } from '../util/async'
import { LineReader } from '../util/line_reader'
import { canonical, samePath } from '../util/paths'
import { parse, text } from './json'
import type { Json } from './json'

/** A file and when it came to be (Unix ms). */
export interface Created {
  file: string
  at: number
}

/** An agent's own folder: the one the run was given, else the one the environment names, else the usual one in the home. */
export function agentHome(given: string | null, variable: string, usual: string): string {
  return given ?? (process.env[variable] || path.join(home.dir(), usual))
}

/** Whether two paths are one folder: agents write the real path, Cosmo the one the user opened. */
export const sameFolder = (a: string, b: string): boolean => samePath(canonical(a), canonical(b))

/** The names in a folder (none when it cannot be read). */
export async function namesIn(dir: string): Promise<string[]> {
  return fsp.readdir(dir).catch(() => [])
}

/** `file`, when it was created at `since` (Unix ms) or later. */
export async function createdSince(file: string, since: number): Promise<Created[]> {
  const stat = await fsp.stat(file).catch(() => null)
  if (!stat?.isFile()) return []
  // Some file systems keep no time of birth.
  const at = stat.birthtimeMs || stat.mtimeMs
  return at >= since ? [{ file, at }] : []
}

/** The JSONL files straight in `dir` created at `since` or later. */
export async function newTranscripts(dir: string, since: number): Promise<Created[]> {
  const names = (await namesIn(dir)).filter((name) => name.endsWith('.jsonl'))
  return (await mapLimit(names, 16, (name) => createdSince(path.join(dir, name), since))).flat()
}

/** Folders in `dir` something was added to at `since` or later. `inside` looks at a folder of that name in each instead. */
export async function touchedFolders(dir: string, since: number, inside = ''): Promise<string[]> {
  const folders = (await namesIn(dir)).map((name) => path.join(dir, name, inside))
  const touched = await mapLimit(folders, 16, async (folder) => {
    const stat = await fsp.stat(folder).catch(() => null)
    return stat?.isDirectory() === true && stat.mtimeMs >= since
  })
  return folders.filter((_, i) => touched[i])
}

/** The first of `files` that is there. */
export async function firstThere(files: readonly string[]): Promise<string | null> {
  for (const file of files) if ((await fsp.stat(file).catch(() => null))?.isFile()) return file
  return null
}

/** The first `count` records of a transcript, those it has so far. */
export async function headRecords(file: string, count: number): Promise<Json[]> {
  const reader = new LineReader(file)
  const records: Json[] = []
  while (records.length < count) {
    const { lines } = await reader.read(64 * 1024)
    if (lines.length === 0) break
    records.push(...lines.map(parse).filter((r) => r !== null))
  }
  return records.slice(0, count)
}

/** A JSONL file that says which folder each session works in; read on as it grows. */
export class FolderIndex {
  private readonly lines: LineReader
  private folders = new Map<string, string>()

  constructor(
    file: string,
    private readonly idField: string,
    private readonly folderField: string
  ) {
    this.lines = new LineReader(file)
  }

  /** The folder of session `id` (the last line about it counts). */
  async folderOf(id: string): Promise<string | null> {
    const { lines, restarted } = await this.lines.read()
    if (restarted) this.folders.clear()
    for (const line of lines) {
      const record = parse(line)
      const folder = text(record?.[this.folderField])
      if (folder) this.folders.set(text(record?.[this.idField]), folder)
    }
    return this.folders.get(id) ?? null
  }
}
