import fs from 'node:fs'
import { SourceMap, type SourceMapPayload } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inside } from '../util/paths'

/** Where an element of a page is written: from what the development build of its framework says, to a file of the worktree. */

/** What a page says about the place: a file as its tools named it, or a script and a place in it. */
export interface Frame {
  file: string
  line: number | null
  column: number | null
}

/** The scripts of a stack (`at Cart (http://localhost:5173/src/cart.tsx:12:5)`), without the framework's own. */
export function framesOf(stack: string): Frame[] {
  return [...stack.matchAll(/(?:\(|at |@)((?:[a-z][a-z-]*:\/\/|\/)[^\s()]*?(?:\([^\s()]*\)[^\s()]*?)*):(\d+):(\d+)\)?$/gim)]
    .map(([, file, line, column]) => ({ file: file!, line: Number(line), column: Number(column) }))
    .filter(({ file }) => !/node_modules|\/@vite\/|\/@react-refresh|\/\.vite\/|react-dom|jsx-(dev-)?runtime/.test(file))
}

/** The file of the worktree a tool's name means (`webpack-internal:///(app)/./src/a.tsx`, `/src/a.tsx?t=1`, `/@fs/home/me/a.vue`, `/@fs/C:/me/a.vue`), relative to it. */
export function fileOf(name: string, worktree: string): string | null {
  const plain = decoded(name.replace(/^file:\/\/(?=\/)/, '').replace(/[?#].*$/, ''))
  if (name.startsWith('file://') || path.isAbsolute(plain)) {
    const file = name.startsWith('file://') ? fileURLToPath(new URL(plain, 'file://')) : plain
    if (isSource(file, worktree)) return within(file, worktree)
  }
  const parts = plain.replaceAll(path.sep, '/').replace(/^[a-z][a-z+-]*:\/{2,3}/i, '').replace(/^\/?@fs\//, '/').split('/').filter((part) => part && part !== '.' && !/^\(.*\)$/.test(part))
  if (parts.includes('..')) return null
  // What stands before the path is the server, or a name the tool gave the project.
  for (let from = 0; from < Math.min(parts.length, 12); from++) {
    const file = path.join(worktree, ...parts.slice(from))
    if (isSource(file, worktree)) return within(file, worktree)
  }
  return null
}

const within = (file: string, worktree: string): string => path.relative(worktree, file).replaceAll(path.sep, '/')

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
const isSource = (file: string, worktree: string): boolean => !file.includes('node_modules') && Boolean(fs.statSync(file, { throwIfNoEntry: false })?.isFile()) && inside(file, worktree)

/** The first of these places that is in the worktree. `load` reads a script or a map of the page's server. */
export async function placeOf(frames: readonly Frame[], worktree: string, load: (url: string) => Promise<string | null>): Promise<{ file: string; line: number | null } | null> {
  for (const frame of frames.slice(0, 8)) {
    const isScript = /^https?:/.test(frame.file)
    const mapped = isScript && frame.line !== null ? await throughMap(frame, load) : null
    const file = fileOf(mapped?.file ?? frame.file, worktree)
    // The line of a script that has no map is the one of what the tool made of the file.
    if (file) return { file, line: mapped ? mapped.line : isScript || frame.file.startsWith('webpack') ? null : frame.line }
  }
  return null
}

async function throughMap({ file, line, column }: Frame, load: (url: string) => Promise<string | null>): Promise<Frame | null> {
  const script = await load(file)
  const at = script && [...script.matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1]
  if (!at) return null
  const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/s.exec(at)
  const text = inline ? (inline[1] ? Buffer.from(inline[2]!, 'base64').toString('utf8') : decoded(inline[2]!)) : await load(new URL(at, file).href)
  if (!text) return null
  try {
    const entry = new SourceMap(JSON.parse(text) as SourceMapPayload).findEntry(line! - 1, (column ?? 1) - 1)
    if (!('originalSource' in entry) || !entry.originalSource) return null
    // A map names its files from where it is.
    const source = entry.originalSource
    return { file: /^[a-z][a-z+-]*:|^\//i.test(source) ? source : new URL(source, file).href, line: entry.originalLine + 1, column: entry.originalColumn + 1 }
  } catch {
    return null
  }
}
