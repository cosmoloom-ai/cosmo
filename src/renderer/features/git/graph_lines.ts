import type { Commit } from '../../../core/git'

/** What passes through a commit's row, by columns. */
export interface RowLines {
  /** Lines from above that end in its dot. */
  into: number[]
  /** Lines that only pass by. */
  past: number[]
  /** Lines that fold into the commit's own column below it. */
  fold: number[]
}

/** The lines of every row: a column holds the hash of the commit its line leads down to. */
export function graphLines(commits: readonly Pick<Commit, 'hash' | 'parents' | 'lane' | 'parent_lanes'>[]): RowLines[] {
  const columns: (string | null)[] = []
  return commits.map(({ hash, parents, lane, parent_lanes }) => {
    const before = columns.map((leads, column) => ({ leads, column })).filter(({ leads }) => leads !== null)
    for (const { leads, column } of before) if (leads === hash || (leads === parents[0] && parent_lanes[0] !== column)) columns[column] = null
    parents.forEach((parent, i) => (columns[parent_lanes[i]!] = parent))
    const others = before.filter(({ leads }) => leads !== hash)
    return {
      into: before.filter(({ leads }) => leads === hash).map(({ column }) => column),
      past: others.filter(({ leads, column }) => columns[column] === leads).map(({ column }) => column),
      fold: others.filter(({ leads, column }) => columns[column] !== leads).map(({ column }) => (column === lane ? -1 : column)).filter((column) => column >= 0)
    }
  })
}
