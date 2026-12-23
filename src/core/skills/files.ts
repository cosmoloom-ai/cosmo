import { chmodSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { current } from '../plugin_catalog'
import { logWarn, writeAtomic } from '../store'
import { mapLimit } from '../util/async'
import { walk } from '../util/walk'
import { Skill } from './skill'

/** One file of a skill's folder. */
export interface SkillFile {
  /** Inside the folder, with `/`. */
  path: string
  data: Buffer
  /** A script the agent runs. */
  executable: boolean
}

const text = (file: string, content: string): SkillFile => ({ path: file, data: Buffer.from(content), executable: false })

/**
 * What a skill's folder holds: for one read from a folder that folder's files as they are, else its `SKILL.md`; and the shared
 * references it names, unless the author has a file of that name.
 */
export async function files(skill: Skill): Promise<SkillFile[]> {
  const own = skill.dir === null ? [text('SKILL.md', Skill.toMarkdown(skill))] : await folderFiles(skill.dir)
  const shared = skill.references.flatMap((name) => {
    const file = `references/${name}.md`
    const content = own.some((f) => f.path === file) ? undefined : current().references.get(name)
    return content === undefined ? [] : [text(file, content)]
  })
  return [...own, ...shared]
}

/** Most the files of one skill may hold together. */
const FOLDER_LIMIT = 64 << 20

/**
 * The files under `dir`, by path. Links and hidden entries (`.DS_Store`, `.git`) are left out: a link in a repository's skill could
 * otherwise copy a file from anywhere on this computer into the agents' folders.
 */
async function folderFiles(dir: string): Promise<SkillFile[]> {
  const found = await walk(dir, (name) => name.startsWith('.'))
  const paths = found.filter(({ entry }) => entry.isFile()).map((file) => file.path)
  const stats = await mapLimit(paths, 16, (file) => fs.stat(path.join(dir, file)))
  let total = 0
  const kept = paths.filter((_, i) => (total += stats[i]!.size) <= FOLDER_LIMIT)
  if (kept.length < paths.length) logWarn(`the skill in ${dir} is larger than ${FOLDER_LIMIT >> 20} MB: ${paths.length - kept.length} of its files are left out`)
  return mapLimit(kept, 16, async (file, i) => ({ path: file, data: await fs.readFile(path.join(dir, file)), executable: (stats[i]!.mode & 0o111) !== 0 }))
}

/** Write a skill's files into `dir`, those that differ. */
export async function writeFiles(dir: string, all: readonly SkillFile[]): Promise<void> {
  await mapLimit(all, 16, async ({ path: inside, data, executable }) => {
    const file = path.join(dir, inside)
    const old = await fs.readFile(file).catch(() => null)
    if (!old?.equals(data)) writeAtomic(file, data)
    if (executable && process.platform !== 'win32') {
      const { mode } = statSync(file)
      if ((mode & 0o111) === 0) chmodSync(file, mode | 0o755)
    }
  })
}
