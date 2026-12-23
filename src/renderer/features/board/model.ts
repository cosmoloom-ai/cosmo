import { laneOf } from '../../../core/workspace_lanes'
import type { Lane } from '../../../shared/board'
import { type Work, WORK_GROUPS } from '../../../shared/work'
import type { Tree } from '../../../shared/worktrees'
import { workIn } from '../worktrees/work_in'

export interface Project {
  root: string
  name: string
  trees: readonly Tree[]
}

/** A worktree on the board. */
export interface Card {
  /** Its folder. */
  id: string
  root: string
  project: string
  tree: Tree
  /** The session in it that needs the user most, and how many there are. */
  work: Work | undefined
  sessions: number
  lane: string
}

const urgency = ({ work }: Card): number => (work ? WORK_GROUPS.indexOf(work.group) : WORK_GROUPS.length)

/** The cards of all projects: those that are pinned first, then those that wait for the user, those that work, and the rest by name. */
export function cardsOf(projects: readonly Project[], work: readonly Work[], lanes: readonly Lane[], moved: Readonly<Record<string, string>>): Card[] {
  const cards = new Map<string, Card>()
  // A worktree that is open as a project of its own is listed by both: it belongs to the one it was made from.
  for (const { root, name, trees } of projects.toSorted((a, b) => Number(isOwn(b)) - Number(isOwn(a)))) {
    const paths = trees.map(({ path }) => path)
    for (const tree of trees) {
      if (tree.gone || cards.has(tree.path)) continue
      const here = workIn(work, root, tree.path, paths)
      // Nothing is going on in the project's own folder, and nobody said otherwise.
      if (tree.is_main && !here.length && !tree.card && !tree.comment.trim()) continue
      cards.set(tree.path, { id: tree.path, root, project: name, tree, work: here[0], sessions: here.length, lane: laneOf(moved[tree.path] ?? tree.card, lanes)?.id ?? '' })
    }
  }
  return [...cards.values()].sort((a, b) => Number(b.tree.pinned) - Number(a.tree.pinned) || urgency(a) - urgency(b) || a.tree.name.localeCompare(b.tree.name, undefined, { numeric: true }))
}
const isOwn = ({ root, trees }: Project): boolean => trees.some(({ is_main, path }) => is_main && path === root)

/** Every word is somewhere in its name, branch, project, comment, task or links. */
export function matches({ tree: { name, branch, comment, links }, project, work }: Card, words: readonly string[]): boolean {
  if (!words.length) return true
  const text = [name, branch, project, comment, work?.title, ...links.map(({ key }) => key)].join('\n').toLocaleLowerCase()
  return words.every((word) => text.includes(word))
}
