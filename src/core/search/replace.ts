import fsp from 'node:fs/promises'
import { contentIn, TextDocument } from '../files'
import { replaceFile } from '../store'
import { logWarn } from '../store/log'
import { reason } from '../util/paths'
import { Slices } from '../util/slices'
import { type Options, pattern } from './options'

/** What to replace: the matches of a search in these files. */
export interface Replacement {
  query: string
  options: Options
  /** With a pattern `$1`, `$<name>` and `$&` stand for what it found; otherwise the text is taken as it is. */
  text: string
}

/** Lines of a file, counted from 1: only the matches in them. Null: all. */
export interface ReplaceIn {
  path: string
  lines: readonly number[] | null
}

export interface Replaced {
  files: number
  matches: number
  /** Files that could not be written, or changed meanwhile. */
  failed: string[]
  /** Puts the files back that still hold what was written; returns the ones that do not. */
  undo(): Promise<string[]>
}

/** Replaces the matches in one text, line by line as the search finds them. */
export function replaceInText(text: string, { query, options, text: insert }: Replacement, only: ReadonlySet<number> | null = null): { text: string; count: number } {
  const wanted = pattern(query, options)
  let count = 0
  const lines = text.split('\n').map((line, i) => {
    if (only && !only.has(i + 1)) return line
    const end = line.endsWith('\r') ? '\r' : ''
    return (end ? line.slice(0, -1) : line).replace(wanted, (match: string, ...rest: unknown[]) => {
      // The search shows no empty match (`x*`), so nothing is put there either.
      if (match === '') return ''
      count++
      return options.regex ? expand(insert, match, rest) : insert
    }) + end
  })
  return { text: count ? lines.join('\n') : text, count }
}

/** `$1`, `$<name>`, `$&` and `$$` in a new text. `rest`: what JavaScript gives after the match: the groups, the place, the line, the named groups. */
function expand(insert: string, match: string, rest: readonly unknown[]): string {
  const named = typeof rest.at(-1) === 'object' ? (rest.at(-1) as Record<string, string | undefined>) : {}
  const groups = rest.slice(0, rest.findIndex((value) => typeof value === 'number'))
  return insert.replace(/\$(?:([$&])|(\d{1,2})|<([^>]+)>)/g, (whole, sign?: string, number?: string, name?: string) => {
    if (sign) return sign === '$' ? '$' : match
    if (name) return name in named ? (named[name] ?? '') : whole
    const index = Number(number)
    return index >= 1 && index <= groups.length ? ((groups[index - 1] as string | undefined) ?? '') : whole
  })
}

/** Replaces matches in files. Each is written only when it still is what was read, whole or not at all. */
export async function replaceInFiles(root: string, files: readonly ReplaceIn[], replacement: Replacement): Promise<Replaced> {
  const slices = new Slices()
  const written: { file: string; path: string; before: Buffer; after: Buffer }[] = []
  const failed: string[] = []
  let matches = 0
  for (const { path, lines } of files) {
    if (slices.over()) await slices.pause()
    try {
      const file = contentIn(root, path)
      const before = await fsp.readFile(file)
      const doc = await TextDocument.open(file)
      if (!doc || doc.read_only) throw new Error('not a text that can be written')
      const { text, count } = replaceInText(before.toString('utf8'), replacement, lines && new Set(lines))
      if (!count) continue
      const after = Buffer.from(text)
      if (!replaceFile(file, after, before)) throw new Error('it changed meanwhile')
      matches += count
      written.push({ file, path, before, after })
    } catch (e) {
      logWarn(`replace in ${path}: ${reason(e)}`)
      failed.push(path)
    }
  }
  return {
    files: written.length, matches, failed,
    async undo() {
      const kept: string[] = []
      for (const { file, path, before, after } of written.splice(0)) {
        if (slices.over()) await slices.pause()
        try {
          if (!replaceFile(file, before, after)) kept.push(path)
        } catch {
          kept.push(path)
        }
      }
      return kept
    }
  }
}
