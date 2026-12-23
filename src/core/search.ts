import { resolve } from './files/ops'
import { which } from './process'
import { searchBuiltIn } from './search/builtin'
import { type FileMatches, type Found, MAX_RESULTS, Results } from './search/found'
import type { Options } from './search/options'
import { searchWithRipgrep } from './search/ripgrep'

/**
 * Search in files (Files › Search text, Find in Folder): with ripgrep when it is on PATH, else built in, by the same rules:
 * hidden files too, `.git` never, nothing git ignores, nothing larger than 5 MB, no binary files.
 */
export { type FileMatches, type Found, type Match, MAX_RESULTS } from './search/found'
export { type Options, splitGlobs } from './search/options'
export { type Replaced, type ReplaceIn, replaceInFiles, type Replacement } from './search/replace'

/** Longer than any search somebody waits for: a folder on a network that does not answer. */
const LIMIT_MS = 5 * 60_000

export interface SearchRun {
  max?: number
  signal?: AbortSignal
  /** Gets each file with matches as it is found. */
  onFound?: (file: FileMatches) => void
}

/** Search `query` under `scope` (a folder relative to `root`, `''`: everywhere). A stopped search returns what it had. */
export async function search(
  root: string,
  scope: string,
  query: string,
  options: Options,
  { max = MAX_RESULTS, signal, onFound }: SearchRun = {}
): Promise<Found> {
  const results = new Results(max, onFound)
  // Refuses a folder outside the root.
  resolve(root, scope)
  const folder = scope.replace(/^\/+|\/+$/g, '')
  const stop = AbortSignal.any([AbortSignal.timeout(LIMIT_MS), ...(signal ? [signal] : [])])
  if (query && !stop.aborted) await (which('rg') ? searchWithRipgrep : searchBuiltIn)(root, folder, query, options, results, stop)
  if (stop.aborted) results.truncated = true
  return results.finish()
}
