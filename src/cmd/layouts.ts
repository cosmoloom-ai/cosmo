import fs from 'node:fs'
import { askAndPrint } from './app'
import { Usage } from './command'
import type { Context, Words } from './context'
import { about, type Named } from './panes'
import { pathOf } from './paths'

export const export_ = (c: Context, a: Named & { tab: string | null }): Promise<void> => askAndPrint(c, 'layout.get', { ...about(a), tab: a.tab })

/** From a file or standard input (`-`): an exported layout, or its tree alone. */
export async function apply(c: Context, a: Words & { workspace: string | null; tab: string | null; focus: boolean }): Promise<void> {
  const source = a.words[0]!
  const doc = parse(source, await read(c, source))
  const tree = doc?.result?.tree ?? doc?.tree ?? doc
  await askAndPrint(c, 'layout.apply', { workspace: a.workspace, tab: a.tab, tree, focus: a.focus })
}

async function read(c: Context, source: string): Promise<string> {
  if (source === '-') return c.io.stdin()
  try {
    return fs.readFileSync(pathOf(source), 'utf8')
  } catch (e) {
    throw new Error(`cannot read ${source}`, { cause: e })
  }
}

function parse(source: string, text: string): any {
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new Usage(`${source} is not JSON: ${(e as Error).message}`)
  }
}

interface SetRatio extends Words {
  path: string | null
  split: string | null
  divider: number | null
  ratio: number | null
}

/** `--path 0.1.2`: divider 2 of the split at 0.1; or both apart (`--split 0.1 --divider 2`). */
export async function setRatio(c: Context, a: SetRatio): Promise<void> {
  if (a.ratio === null) throw new Usage('missing required --ratio')
  const split = indexes(a.path ?? a.split ?? '')
  const divider = a.path === null ? (a.divider ?? 0) : (split.pop() ?? 0)
  await askAndPrint(c, 'layout.ratio', { tab: a.words[0], split, divider, ratio: a.ratio })
}

const indexes = (path: string): number[] =>
  path
    .split(/[.,]/)
    .filter(Boolean)
    .map((index) => {
      if (!/^\d+$/.test(index)) throw new Usage(`invalid index ${index}`)
      return Number(index)
    })
