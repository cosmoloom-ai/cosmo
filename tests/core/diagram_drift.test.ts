import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { codeBoxes, type Difference, differences, differenceText } from '../../src/core/diagrams/drift'
import { Diagram } from '../../src/core/diagrams/model'
import { linksOf } from '../../src/core/knowledge/code/links'
import { CodeIndex } from '../../src/core/knowledge/code'
import { driftOf } from '../../src/main/diagram_drift'
import { folder, write } from './util/sandbox'
import { within } from '../limits'

type Boxes = Record<string, { code?: string[]; contains?: string[] }>
const diagram = (boxes: Boxes, lines: [string, string][] = [], kind = 'c4-component'): Diagram =>
  Diagram.from({ version: 1, kind, title: 'Shop', nodes: Object.entries(boxes).map(([id, data]) => ({ id, type: 'component', label: id, data })), edges: lines.map(([source, target], i) => ({ id: `e${i}`, source, target, type: 'uses' })) })

const FILES = {
  'src/cart/add.ts': "import { price } from '../prices/price'\nexport const add = (id: string) => price(id)\n",
  'src/cart/remove.ts': "import { price } from '../prices/price'\nexport const remove = (id: string) => price(id)\n",
  'src/prices/price.ts': 'export const price = (id: string) => id.length\n',
  'src/orders/order.ts': "import { add } from '../cart/add'\nexport const order = add\n",
  'src/mail/send.ts': 'export const send = () => {}\n',
  'src/mail/send.test.ts': "import { price } from '../prices/price'\nprice('a')\n"
}
const project = (files: Record<string, string> = FILES): string => {
  const root = folder('shop')
  for (const [file, text] of Object.entries(files)) write(path.join(root, file), text)
  return root
}
const found = async (d: Diagram, root = project()): Promise<string[] | null> => (await driftOf(d, root, root, true))?.map((one: Difference) => differenceText(d, one)) ?? null

describe('a diagram and the code its boxes name', () => {
  const boxes: Boxes = { cart: { code: ['src/cart/**'] }, prices: { code: ['src/prices'] }, orders: { code: ['src/orders/order.ts:2'] }, mail: { code: ['src/mail/*.ts'] } }

  it('say the same: there is nothing to tell', async () => {
    // Which way a line points does not matter: some stand for data that comes back.
    expect(await found(diagram(boxes, [['cart', 'prices'], ['cart', 'orders']]))).toEqual([])
    // Nothing names code, so nobody knows.
    expect(await found(diagram({ cart: {}, prices: {} }))).toBeNull()
  })

  it('differ in a line that is missing, once for two boxes, whatever a test imports', async () => {
    expect(await found(diagram(boxes, [['orders', 'cart']]))).toEqual(['`cart` uses `prices` in the code (src/cart/add.ts imports src/prices/price.ts), and no line joins them'])
  })

  it('differ in code that is gone, and in a folder without a box', async () => {
    const { mail: _, ...others } = boxes
    expect(await found(diagram({ ...others, old: { code: ['src/old/**', 'src/cart/add.ts'] } }, [['cart', 'prices'], ['orders', 'cart'], ['old', 'prices'], ['old', 'orders'], ['old', 'cart']]))).toEqual(['`old` names src/old/**, which is not there', 'no box names src/mail/'])
  })

  it('are only compared by imports where lines stand for them', async () => {
    expect(await found(diagram(boxes, [], 'uml-sequence'))).toEqual([])
    // A class diagram shows the classes it is about, not all there are.
    const { mail: _, ...some } = boxes
    expect(await found(diagram(some, [['cart', 'prices'], ['orders', 'cart']], 'uml-class'))).toEqual([])
  })

  it('let a line at a frame speak for the boxes in it, but not the frame around both', () => {
    const inside = (contains: string[], lines: [string, string][]): Difference[] => {
      const d = diagram({ shop: { contains }, cart: { code: ['src/cart'] }, prices: { code: ['src/prices'] } }, lines)
      expect(codeBoxes(d).map(({ id }) => id)).toEqual(['cart', 'prices'])
      return differences(d, [], { joined: [{ from: 0, to: 1, via: ['a', 'b'], count: 1 }], outside: [] })
    }
    expect(inside(['cart'], [['shop', 'prices']])).toEqual([])
    expect(inside(['cart'], [])).toHaveLength(1)
    expect(inside(['cart', 'prices'], [['shop', 'prices']])).toHaveLength(1)
  })

  it('without an index of the project, tell only what is gone', async () => {
    const root = project()
    expect(await driftOf(diagram({ cart: { code: ['src/cart'] }, prices: { code: ['src/prices', 'src/no'] } }), root, root, false)).toEqual([{ kind: 'gone', box: 'prices', path: 'src/no' }])
  })
})

describe('what the code says about boxes', () => {
  const files = ['src/app.ts', 'src/cart/add.ts', 'src/cart/deep/x.ts', 'src/shared.ts']
  it('gives a file to the box that names it closest; one that two name says nothing', () => {
    const imports = [{ from: 'src/app.ts', to: 'src/cart/add.ts' }, { from: 'src/cart/add.ts', to: 'src/shared.ts' }]
    expect(linksOf([['src'], ['src/cart/**/*']], files, imports, () => true).joined.map(({ from, to }) => [from, to])).toEqual([[0, 1], [1, 0]])
    expect(linksOf([['src/app.ts'], ['src/cart'], ['src/cart']], files, imports, () => true).joined).toEqual([])
  })

  it('is quick in a large project', async () => {
    const root = folder('large')
    const many = Array.from({ length: 20_000 }, (_, i) => `src/part${i % 40}/file${i}.ts`)
    const imports = many.map((from, i) => ({ from, to: many[(i * 7 + 3) % many.length]! }))
    const boxes = Array.from({ length: 40 }, (_, i) => [i % 2 ? `src/part${i}/**` : `src/part${i}/*.ts`])
    const start = performance.now()
    expect(linksOf(boxes, many, imports, () => true).joined.length).toBeGreaterThan(30)
    expect(performance.now() - start).toBeLessThan(within(1500))
    const index = new CodeIndex(root, path.join(root, 'index.db'))
    expect(index.links([['src/**']])).toEqual({ joined: [], outside: [] })
    index.close()
  })
})
