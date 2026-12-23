import { describe, expect, it } from 'vitest'
import { Diagram, type Node } from '../../src/core/diagrams/model'
import { changedIds, mergeDiagrams, same } from '../../src/shared/diagram_merge'

const node = (id: string, more: Partial<Node> = {}): Node => ({ id, type: 'box', label: id, position: { x: 0, y: 0 }, data: {}, ...more })
const diagram = (nodes: Node[], edges: [string, string][] = []): Diagram => ({ ...Diagram.default(), kind: 'freeform', title: 'T', nodes, edges: edges.map(([source, target]) => ({ id: `${source}-${target}`, source, target, type: 'arrow', data: {} })) })

describe('two changes to one diagram', () => {
  const base = diagram([node('a'), node('b'), node('c')], [['a', 'b'], ['b', 'c']])

  it('keeps what each side did to different things', () => {
    const mine = { ...base, nodes: [node('a', { position: { x: 80, y: 0 } }), node('b'), node('c')] }
    const theirs = { ...base, title: 'New', nodes: [node('a', { label: 'Orders' }), node('b'), node('c'), node('d')] }
    const merged = mergeDiagrams(base, mine, theirs)
    expect(merged.title).toBe('New')
    expect(merged.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(merged.nodes[0]).toMatchObject({ label: 'Orders', position: { x: 80, y: 0 } })
  })

  it('keeps mine where both changed the same field, and a place whole', () => {
    const mine = { ...base, nodes: [node('a', { label: 'Mine', position: { x: 10, y: 0 } }), node('b'), node('c')] }
    const theirs = { ...base, nodes: [node('a', { label: 'Theirs', position: { x: 0, y: 99 } }), node('b'), node('c')] }
    expect(mergeDiagrams(base, mine, theirs).nodes[0]).toMatchObject({ label: 'Mine', position: { x: 10, y: 0 } })
  })

  it('does not throw away what I changed when the other side took it out, and leaves no line without an end', () => {
    const mine = { ...base, nodes: [node('a', { label: 'Mine' }), node('b'), node('c')] }
    const theirs = diagram([node('b')])
    const merged = mergeDiagrams(base, mine, theirs)
    expect(merged.nodes.map((n) => n.id).sort()).toEqual(['a', 'b'])
    expect(merged.edges).toEqual([])
  })

  it('joins what both put into a frame', () => {
    const frame = (contains: string[]) => diagram([node('z', { type: 'zone', data: { contains } }), node('a'), node('b'), node('c')])
    expect(mergeDiagrams(frame(['a', 'b']), frame(['a', 'b', 'c']), frame(['b'])).nodes[0]!.data.contains).toEqual(['b', 'c'])
  })

  it('takes back one step and nothing that came after it', () => {
    const step = { ...base, nodes: [node('a', { position: { x: 50, y: 0 } }), node('b'), node('c')] }
    const later = { ...step, nodes: [...step.nodes, node('agent')] }
    const undone = mergeDiagrams(step, later, base)
    expect(undone.nodes[0]!.position).toEqual({ x: 0, y: 0 })
    expect(undone.nodes.map((n) => n.id)).toContain('agent')
  })

  it('names what differs', () => {
    const next = { ...base, nodes: [node('a'), node('b', { label: 'B2' }), node('c'), node('d')] }
    expect(changedIds(base, next)).toEqual(['b', 'd'])
    expect(same({ a: 1, b: undefined }, { a: 1 })).toBe(true)
  })
})
