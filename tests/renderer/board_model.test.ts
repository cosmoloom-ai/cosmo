import { expect, it } from 'vitest'
import { BUILT_IN } from '../../src/core/workspace_lanes'
import { type Card, cardsOf, matches } from '../../src/renderer/features/board/model'
import { neighbour } from '../../src/renderer/kit/drag_cards'
import type { Work } from '../../src/shared/work'
import type { Tree } from '../../src/shared/worktrees'

const LANES = BUILT_IN.map((lane) => ({ ...lane, usual: true }))
const tree = (path: string, over: Partial<Tree> = {}): Tree => ({
  path, name: path.split('/').at(-1)!, branch: null, is_main: false, locked: false, gone: false, status: null, reading: false, comment: '', card: null, pinned: false, muted: false, parent: null, pull: null, clashes: [], links: [], members: null, ...over
})
const work = (cwd: string, over: Partial<Work> = {}): Work => ({
  root: '/shop', id: cwd, title: `In ${cwd}`, agent: 'codex', role: null, status: 'working', group: 'working', now: '', asks: [], branch: null, cwd, since: 0, live: true, helpers: [], ...over
})
const names = (cards: readonly Card[]): string[] => cards.map(({ tree: { name }, lane }) => `${name} ${lane}`)
const shop = (...trees: Tree[]) => [{ root: '/shop', name: 'shop', trees }]

it('puts a worktree into the lane of its status, or where it was just moved to', () => {
  const trees = [tree('/w/a', { card: 'completed' }), tree('/w/b'), tree('/w/c', { card: 'their-own' }), tree('/w/d', { gone: true })]
  expect(names(cardsOf(shop(...trees), [], LANES, {}))).toEqual(['a completed', 'b in-progress', 'c in-progress'])
  expect(names(cardsOf(shop(...trees), [], LANES, { '/w/a': 'todo' }))[0]).toBe('a todo')
})

it('shows the project\'s own folder only when something is going on there', () => {
  const main = tree('/shop', { is_main: true })
  expect(cardsOf(shop(main), [], LANES, {})).toEqual([])
  expect(cardsOf(shop(main), [work('/shop/src')], LANES, {})).toHaveLength(1)
  expect(cardsOf(shop({ ...main, comment: 'Look at this' }), [], LANES, {})).toHaveLength(1)
  // A session in a worktree below it is not in it.
  expect(names(cardsOf(shop(main, tree('/shop/trees/a')), [work('/shop/trees/a')], LANES, {}))).toEqual(['a in-progress'])
})

it('has those that are pinned first, then those that wait for the user, those that work, and the rest by name', () => {
  const trees = ['/w/t10', '/w/t2', '/w/busy', '/w/asks', '/w/kept'].map((path) => tree(path, { pinned: path === '/w/kept' }))
  const cards = cardsOf(shop(...trees), [work('/w/busy'), work('/w/busy', { id: '2' }), work('/w/asks', { group: 'turn' })], LANES, {})
  expect(cards.map(({ tree: { name } }) => name)).toEqual(['kept', 'asks', 'busy', 't2', 't10'])
  expect(cards[2]!.sessions).toBe(2)
})

it('lists a worktree once when it is open as a project of its own, too', () => {
  const trees = [tree('/shop', { is_main: true }), tree('/w/a')]
  const cards = cardsOf([{ root: '/w/a', name: 'a', trees }, ...shop(...trees)], [], LANES, {})
  expect(cards.map(({ root, project }) => [root, project])).toEqual([['/shop', 'shop']])
})

it('finds a card by its branch, project, comment, task or links', () => {
  const [card] = cardsOf(shop(tree('/w/a', { branch: 'feature/lanes', comment: 'Tests next', links: [{ url: 'https://linear.app/x/issue/SHOP-7', key: 'SHOP-7' }] as Tree['links'] })), [work('/w/a', { title: 'Lane colours' })], LANES, {})
  for (const words of [[], ['lanes', 'shop'], ['tests'], ['colours'], ['shop-7']]) expect(matches(card!, words)).toBe(true)
  expect(matches(card!, ['lanes', 'cart'])).toBe(false)
})

it('takes the keyboard over empty columns, and stays at the ends', () => {
  const columns = [[{ id: 'a' }, { id: 'b' }, { id: 'c' }], [], [{ id: 'd' }], [{ id: 'e' }, { id: 'f' }]]
  const go = (from: string | null, key: string): string | null => neighbour(columns, from, key)
  expect([go('c', 'ArrowRight'), go('d', 'ArrowLeft'), go('d', 'ArrowRight'), go('a', 'ArrowDown'), go('a', 'ArrowUp'), go('a', 'ArrowLeft'), go(null, 'ArrowDown')]).toEqual(['d', 'a', 'e', 'b', null, null, 'a'])
})
