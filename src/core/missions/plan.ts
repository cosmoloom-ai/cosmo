import type { Mission, Step } from './mission'

/** What is wrong with a plan. `blocks`: it cannot start like this; else the user should know before saying yes. */
export interface Problem {
  kind: 'no_steps' | 'no_id' | 'same_id' | 'no_brief' | 'unknown_need' | 'circle' | 'shared_files' | 'no_checks'
  blocks: boolean
  /** The steps it is about, by id. */
  steps: string[]
  /** For `unknown_need` the id that is missing, for `shared_files` the path. */
  detail?: string
}

export function problems({ steps }: Pick<Mission, 'steps'>): Problem[] {
  const found: Problem[] = []
  const add = (kind: Problem['kind'], blocks: boolean, about: string[], detail?: string): void =>
    void found.push({ kind, blocks, steps: about, ...(detail === undefined ? {} : { detail }) })
  if (steps.length === 0) add('no_steps', true, [])

  const ids = steps.map((step) => step.id)
  if (ids.includes('')) add('no_id', true, [])
  for (const id of new Set(ids.filter((id, i) => id && ids.indexOf(id) !== i))) add('same_id', true, [id])
  for (const step of steps) {
    // One agent alone gets the goal as the user wrote it.
    if (!step.brief.trim() && steps.length > 1) add('no_brief', true, [step.id])
    for (const need of step.needs) if (!ids.includes(need)) add('unknown_need', true, [step.id], need)
    if (step.checks.length === 0) add('no_checks', false, [step.id])
  }
  const circle = inCircles(steps)
  if (circle.length > 0) add('circle', true, circle)

  // They would run one after the other instead of side by side.
  const after = found.some((problem) => problem.blocks) ? null : steps.map((step) => before(steps, step))
  if (after) {
    steps.forEach((a, i) =>
      steps.slice(i + 1).forEach((b, k) => {
        if (after[i]!.has(b.id) || after[i + 1 + k]!.has(a.id)) return
        const shared = sharedPath(a.owns, b.owns)
        if (shared !== null) add('shared_files', false, [a.id, b.id], shared)
      })
    )
  }
  return found
}

/** The steps that wait for each other: what is left when every step whose needs are met is taken away, over and over. */
function inCircles(steps: Step[]): string[] {
  const known = new Set(steps.map((step) => step.id))
  let left = steps
  for (;;) {
    const waiting = new Set(left.map((step) => step.id))
    const next = left.filter((step) => step.needs.some((need) => known.has(need) && waiting.has(need)))
    if (next.length === left.length) return left.map((step) => step.id)
    left = next
  }
}

/** Every step `step` waits for, directly or not. */
export function before(steps: Step[], step: Step): Set<string> {
  const found = new Set<string>()
  const queue = [...step.needs]
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (found.has(id)) continue
    found.add(id)
    queue.push(...(steps.find((other) => other.id === id)?.needs ?? []))
  }
  return found
}

/** How many steps wait behind each one, in the longest line: the ones with most behind them start first. */
export function urgency(steps: Step[]): Map<string, number> {
  const known = new Map<string, number>()
  const of = (id: string): number => {
    const seen = known.get(id)
    if (seen !== undefined) return seen
    // Against a circle; `problems` refuses such a plan.
    known.set(id, 0)
    const behind = steps.filter((step) => step.needs.includes(id)).map((step) => 1 + of(step.id))
    known.set(id, Math.max(0, ...behind))
    return known.get(id)!
  }
  for (const step of steps) of(step.id)
  return known
}

/** A path both lists cover, or null. A path covers all that is below it; a pattern counts up to its first star. */
export function sharedPath(a: string[], b: string[]): string | null {
  for (const x of a.map(folders)) {
    for (const y of b.map(folders)) {
      const [short, long] = x.length <= y.length ? [x, y] : [y, x]
      if (short.every((name, i) => name === long[i])) return long.join('/') || '.'
    }
  }
  return null
}

const folders = (path: string): string[] => {
  const names = path.trim().replaceAll('\\', '/').split('/').filter((name) => name && name !== '.')
  const star = names.findIndex((name) => name.includes('*'))
  return star < 0 ? names : names.slice(0, star)
}
