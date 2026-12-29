import { expect, it } from 'vitest'
import { inOrder, insideOf, nested, type Row } from '../../src/renderer/features/worktrees/order'
import type { TreeFacts } from '../../src/shared/trees'
import type { Tree } from '../../src/shared/worktrees'

const tree = (path: string, over: Partial<Tree> = {}): Tree => ({
  path, name: path, branch: null, is_main: false, locked: false, gone: false, status: null, reading: false, comment: '', card: null, pinned: false, muted: false, parent: null, pull: null, clashes: [], links: [], members: null, ...over
})
const said = (rows: readonly Row[]): string[] => rows.map(({ tree: { path }, depth, inside }) => `${'-'.repeat(depth)}${path} ${inside}`)
const paths = (trees: readonly Tree[]): string => trees.map(({ path }) => path).join(' ')

it('orders by what was asked for, with the project\'s own folder and those that are pinned in front', () => {
  const trees = [tree('t10'), tree('t2'), tree('kept', { pinned: true }), tree('main', { is_main: true })]
  const facts = { t10: { used: 5, size: 1 }, t2: { used: 9, size: 3 }, kept: { used: 1, size: 2 } } as unknown as Record<string, TreeFacts>
  expect(paths(inOrder(trees, 'name', facts, () => undefined))).toBe('main kept t2 t10')
  expect(paths(inOrder(trees, 'used', facts, () => undefined))).toBe('main kept t2 t10')
  expect(paths(inOrder(trees, 'size', { ...facts, t10: { ...facts.t10!, size: 8 } }, () => undefined))).toBe('main kept t10 t2')
  expect(paths(inOrder(trees, 'urgent', facts, ({ path }) => (path === 't10' ? 'turn' : 'review')))).toBe('main kept t10 t2')
})

it('puts a worktree under the one it is part of, and leaves out what is folded', () => {
  const trees = [tree('a'), tree('b', { parent: 'a' }), tree('c', { parent: 'b' }), tree('d', { parent: 'gone' }), tree('e', { parent: 'a' })]
  expect(said(nested(trees, new Set()))).toEqual(['a 3', '-b 1', '--c 0', '-e 0', 'd 0'])
  expect(said(nested(trees, new Set(['b'])))).toEqual(['a 3', '-b 1', '-e 0', 'd 0'])
  expect(said(nested(trees, new Set(['a', 'b'])))).toEqual(['a 3', 'd 0'])
  expect(paths(insideOf(trees, 'a'))).toBe('b c e')
})

it('shows every worktree once even when a file holds a loop', () => {
  const trees = [tree('a', { parent: 'b' }), tree('b', { parent: 'a' }), tree('c')]
  expect(said(nested(trees, new Set()))).toEqual(['c 0', 'a 1', '-b 0'])
  expect(paths(insideOf(trees, 'a'))).toBe('b')
})
