import { naturalCmp } from './text'

/** The most files Quick Open shows. */
export const QUICK_OPEN_LIMIT = 50

/** A Quick Open query: the path to look for and perhaps a place in the file (`src/main.rs:12:4`). */
export interface Target {
  path: string
  line: number | null
  column: number | null
}

export function parseTarget(query: string): Target {
  const path = query.trim()
  const parts = /^(.*?):([1-9]\d{0,8})(?::([1-9]\d{0,8}))?$/.exec(path)
  // Not a drive letter (`C:12`) and not `a::12`.
  if (!parts?.[1] || /^[a-z]$|:$/i.test(parts[1])) return { path, line: null, column: null }
  return { path: parts[1], line: Number(parts[2]), column: parts[3] ? Number(parts[3]) : null }
}

/** The words of a query, lower case, without `./`, each once. */
function terms(query: string): string[] {
  const words = query.replaceAll('\\', '/').toLowerCase().split(/\s+/)
  return [...new Set(words.map((w) => w.replace(/^(\.\/)+(?=.)/, '')).filter(Boolean))]
}

interface Known {
  lower: string
  /** Where the file name starts. */
  name: number
}

/** The paths of a listing in lower case, kept while the listing is: a query is asked again with every key typed. */
const lowered = new WeakMap<readonly string[], Known[]>()

function known(path: string): Known {
  const lower = path.replaceAll('\\', '/').toLowerCase()
  return { lower, name: lower.lastIndexOf('/', lower.length - 2) + 1 }
}

function knownOf(files: readonly string[]): Known[] {
  let all = lowered.get(files)
  if (!all || all.length !== files.length) lowered.set(files, (all = files.map(known)))
  return all
}

/**
 * How well `path` fits a word, lower is better, `null` when it does not: its letters are found one after another; gaps
 * cost, a letter after `/`, `.` or `-` gains, and the whole word in the file name gains a lot.
 */
function fuzzy(word: string, { lower, name }: Known): number | null {
  let score = lower.includes(word, name) ? -100 : 0
  let last = -1
  for (const c of word) {
    const found = lower.indexOf(c, last + 1)
    if (found < 0) return null
    if (last >= 0) score += found - last - 1
    const before = lower[found - 1]
    if (before === '/' || before === '.' || before === '-') score -= 5
    last = found + c.length - 1
  }
  return score
}

function scoreOf(words: string[], path: Known): number | null {
  let total = 0
  for (const word of words) {
    const score = fuzzy(word, path)
    if (score === null) return null
    total += score
  }
  return total
}

/** The `limit` best of `files` for `query`, best first (ties: name order). */
export function rank(query: string, files: readonly string[], limit: number): string[] {
  const words = terms(query)
  const paths = knownOf(files)
  // By score; the paths of one score are only sorted when they are shown.
  const byScore = new Map<number, string[]>()
  for (let i = 0; i < files.length; i++) {
    const score = scoreOf(words, paths[i]!)
    if (score === null) continue
    const same = byScore.get(score)
    if (same) same.push(files[i]!)
    else byScore.set(score, [files[i]!])
  }
  const best: string[] = []
  for (const score of [...byScore.keys()].sort((a, b) => a - b)) {
    if (best.length >= limit) break
    best.push(...smallest(byScore.get(score)!, limit - best.length))
  }
  return best
}

/** The first `n` of `list` in name order, without sorting all of a long list. */
function smallest(list: string[], n: number): string[] {
  const kept: string[] = []
  for (const item of list) {
    if (kept.length === n && naturalCmp(item, kept[n - 1]!) >= 0) continue
    let [low, high] = [0, kept.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (naturalCmp(item, kept[middle]!) < 0) high = middle
      else low = middle + 1
    }
    kept.splice(low, 0, item)
    if (kept.length > n) kept.pop()
  }
  return kept
}

/** `rank`, with the matching files opened lately (`history`, the latest first) before the others. */
export function rankWithHistory(query: string, files: readonly string[], history: readonly string[], limit: number): string[] {
  const words = terms(query)
  const matching = history.filter((h) => scoreOf(words, known(h)) !== null)
  const present = matching.length ? new Set(files) : null
  const recent = new Set(matching.filter((h) => present!.has(h)))
  const rest = rank(query, files, limit + recent.size).filter((f) => !recent.has(f))
  return [...recent, ...rest].slice(0, limit)
}
