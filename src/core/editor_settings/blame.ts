import { readBounded } from '../git'

/** Who last changed a line. */
export interface Blame {
  sha: string
  author: string
  /** Unix seconds. */
  time: number
  summary: string
  /** The line is not committed yet. */
  uncommitted: boolean
}

/** What `git blame --porcelain` says of one line. */
export function parseBlame(out: string): Blame | null {
  const sha = /^\S+/.exec(out)?.[0]
  if (!sha) return null
  const [header = ''] = out.split('\n\t', 1)
  const field = (name: string): string => new RegExp(`^${name} (.*)$`, 'm').exec(header)?.[1] ?? ''
  return { sha, author: field('author'), time: Number(field('author-time')) || 0, summary: field('summary'), uncommitted: /^0+$/.test(sha) }
}

/** Blame line `line` (from 1) of `rel`; `null` outside git or for a new file. */
export async function blameLine(root: string, rel: string, line: number): Promise<Blame | null> {
  try {
    return parseBlame(await readBounded(root, ['blame', '--porcelain', '-L', `${line},${line}`, '--', rel], 10_000))
  } catch {
    return null
  }
}
