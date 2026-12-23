import { type KeyboardEvent, useRef, useState } from 'react'
import type { TreeFacts } from '../../../shared/trees'
import type { Work } from '../../../shared/work'
import type { Tree } from '../../../shared/worktrees'
import { useCommand } from '../../lib/commands'
import { openTree } from './open_tree'
import type { Row } from './order'
import { TreeRow } from './tree_row'
import { workIn } from './work_in'
import { useGlide } from '../../kit/glide'
import styles from './worktrees.module.css'

interface RowsProps {
  root: string
  rows: readonly Row[]
  all: readonly Tree[]
  facts: Record<string, TreeFacts> | undefined
  work: readonly Work[]
  picked: ReadonlySet<string>
  folded: ReadonlySet<string>
  onPick: (picked: ReadonlySet<string>) => void
  onFold: (path: string) => void
  onClose: () => void
  onDelete: (trees: readonly Tree[]) => void
  onSparse: (tree: Tree) => void
  onLinks: (tree: Tree) => void
}

/** The list: arrows walk and fold, X chooses, Enter goes there, Delete asks. */
export function Rows({ root, rows, all, facts, work, picked, folded, onPick, onFold, onClose, onDelete, onSparse, onLinks }: RowsProps) {
  const [over, setOver] = useState<Tree | null>(null)
  const last = useRef<string | null>(null)
  const goes = (tree: Tree | undefined): boolean => tree !== undefined && !tree.is_main
  useCommand('worktree.deleteHovered', () => (over && goes(over) ? onDelete([over]) : false))
  const paths = all.map(({ path }) => path)
  const pick = (path: string, shiftKey: boolean): void => {
    const next = new Set(picked)
    const [from, to] = [rows.findIndex(({ tree }) => tree.path === last.current), rows.findIndex(({ tree }) => tree.path === path)]
    if (shiftKey && from >= 0) for (const { tree } of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) goes(tree) && next.add(tree.path)
    else if (!next.delete(path)) next.add(path)
    last.current = path
    onPick(next)
  }
  const byKey = (event: KeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement
    if (/^(input|textarea)$/i.test(target.tagName) || target.closest('[popover]') || event.metaKey || event.ctrlKey || event.altKey) return
    const at = rows.findIndex(({ tree }) => tree.path === target.closest<HTMLElement>('[data-path]')?.dataset.path)
    const row = rows[at]
    if (!row) return
    const { tree, inside } = row
    const walk = (to: number): void => event.currentTarget.querySelectorAll<HTMLElement>('[data-go]')[to]?.focus()
    const act: Record<string, (() => void) | false> = {
      ArrowDown: () => walk(at + 1), ArrowUp: () => walk(Math.max(0, at - 1)),
      ArrowLeft: inside > 0 && !folded.has(tree.path) ? () => onFold(tree.path) : () => walk(Math.max(0, rows.findIndex((one) => one.tree.path === tree.parent))),
      ArrowRight: inside > 0 && folded.has(tree.path) && (() => onFold(tree.path)),
      x: goes(tree) && (() => pick(tree.path, false)),
      Delete: goes(tree) && (() => onDelete(picked.has(tree.path) ? all.filter(({ path }) => picked.has(path)) : [tree]))
    }
    const run = act[event.key === 'Backspace' ? 'Delete' : event.key]
    if (!run) return
    event.preventDefault()
    event.stopPropagation()
    run()
  }
  const isNested = rows.some(({ inside }) => inside > 0)
  return (
    <div ref={useGlide<HTMLDivElement>('trees')} className={styles.rows} data-nested={isNested || undefined} data-picking={picked.size > 0 || undefined} onKeyDown={byKey}>
      {rows.map((row) => {
        const { tree } = row
        return (
          <TreeRow
            key={tree.path} root={root} row={row} all={all} facts={facts?.[tree.path]} work={workIn(work, root, tree.path, paths)} picked={picked.has(tree.path)} isFolded={folded.has(tree.path)}
            onPick={({ shiftKey }) => pick(tree.path, shiftKey)} onFold={() => onFold(tree.path)} onDelete={(more) => onDelete([tree, ...more])} onSparse={() => onSparse(tree)} onLinks={() => onLinks(tree)} onHover={(on) => setOver(on ? tree : null)}
            onOpen={() => {
              onClose()
              void openTree(root, tree.path, work)
            }}
          />
        )
      })}
    </div>
  )
}
