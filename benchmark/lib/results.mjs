// The results of all runs, one folder each: work/results/<task>-<round>-<side>/
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, work } from './common.mjs'

export const sides = ['claude', 'cosmo']
export const names = { claude: 'Claude Code', cosmo: 'Cosmo' }
export const results = join(work, 'results')
export const folderOf = (id, round, side) => join(results, `${id}-${round}-${side}`)

const optional = path => existsSync(path) ? readJson(path) : null

export function allRuns(root = results) {
  if (!existsSync(root)) return []
  return readdirSync(root).filter(name => existsSync(join(root, name, 'run.json'))).sort().map(name => {
    const dir = join(root, name)
    return { ...readJson(join(dir, 'run.json')), name, dir, score: optional(join(dir, 'score.json')), tokens: optional(join(dir, 'tokens.json')) }
  })
}
