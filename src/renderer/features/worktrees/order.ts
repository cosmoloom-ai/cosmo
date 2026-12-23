import type { TreeFacts } from '../../../shared/trees'
import { WORK_GROUPS, type WorkGroup } from '../../../shared/work'
import type { Tree } from '../../../shared/worktrees'

export const SORTS = ['used', 'urgent', 'name', 'size'] as const
export type Sort = (typeof SORTS)[number]

type Compare = (a: Tree, b: Tree) => number
const byName: Compare = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })

/** The project's own folder, those that are pinned, then as the user wants them. `urgency`: the state of the session that needs the user most. */
export function inOrder(trees: readonly Tree[], sort: Sort, facts: Record<string, TreeFacts> | undefined, urgency: (tree: Tree) => WorkGroup | undefined): Tree[] {
  const used: Compare = (a, b) => (facts?.[b.path]?.used ?? 0) - (facts?.[a.path]?.used ?? 0)
  const rank = (tree: Tree): number => {
    const group = urgency(tree)
    return group ? WORK_GROUPS.indexOf(group) : WORK_GROUPS.length
  }
  const by: Record<Sort, Compare> = {
    used, name: () => 0, urgent: (a, b) => rank(a) - rank(b) || used(a, b), size: (a, b) => (facts?.[b.path]?.size ?? 0) - (facts?.[a.path]?.size ?? 0)
  }
  return trees.toSorted((a, b) => Number(b.is_main) - Number(a.is_main) || Number(b.pinned) - Number(a.pinned) || by[sort](a, b) || byName(a, b))
}

export interface Row {
  tree: Tree
  /** How many worktrees it is inside of. */
  depth: number
  /** How many are part of it, and of those. */
  inside: number
}

/** Every worktree under the one it is part of, in the order they come. What is under a folded one is left out. */
export function nested(trees: readonly Tree[], folded: ReadonlySet<string>): Row[] {
  const paths = new Set(trees.map(({ path }) => path))
  const parts = Map.groupBy(trees, ({ parent }) => (parent !== null && paths.has(parent) ? parent : null))
  const rows: Row[] = []
  const seen = new Set<string>()
  const put = (tree: Tree, depth: number, isHidden: boolean): number => {
    if (seen.has(tree.path)) return 0
    seen.add(tree.path)
    const row: Row = { tree, depth, inside: 0 }
    if (!isHidden) rows.push(row)
    for (const part of parts.get(tree.path) ?? []) row.inside += put(part, depth + 1, isHidden || folded.has(tree.path))
    return row.inside + 1
  }
  for (const tree of parts.get(null) ?? []) put(tree, 0, false)
  // Files of an older version may hold a loop: nothing is left out for it.
  for (const tree of trees) put(tree, 0, false)
  return rows
}

/** Everything that is part of a worktree, at any depth. */
export function insideOf(trees: readonly Tree[], path: string): Tree[] {
  const found = new Set([path])
  for (const at of found) for (const tree of trees) if (tree.parent === at) found.add(tree.path)
  return trees.filter((tree) => tree.path !== path && found.has(tree.path))
}
