import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { before, changed, Diagram, forgetBefore, keepBefore, reading, readingsIn, save } from '../../src/core/diagrams'
import { Store } from '../../src/core/store'
import { fileAt } from '../../src/main/code_links'
import { useTemp } from './util/temp'

const { at, write } = useTemp()

const KEY = '.cosmo/diagrams/shop.json'
const SHOP = Diagram.from({
  version: 1, kind: 'c4-container', title: 'Shop',
  nodes: [
    { id: 'web', type: 'container', label: 'Web shop', position: { x: 10, y: 20 }, data: { technology: 'React' } },
    { id: 'api', type: 'container', label: 'Order API', description: 'Takes orders', position: { x: 300, y: 20 }, data: { technology: 'Fastify', code: ['src/orders/**'] } },
    { id: 'db', type: 'database', label: 'Orders', position: { x: 600, y: 20 }, data: {} },
    { id: 'inside', type: 'system', label: 'Inside', position: { x: 0, y: 0 }, data: { contains: ['api', 'db'], size: { w: 800, h: 300 } } }
  ],
  edges: [{ id: 'e1', source: 'web', target: 'api', type: 'uses', label: 'orders', data: { technology: 'HTTPS' } }, { id: 'e2', source: 'api', target: 'db', type: 'uses' }]
})
const nodeOf = (d: Diagram, id: string) => Diagram.node(d, id)

describe('a change of a diagram', () => {
  it('names only what is different; everything else stays, with its place', () => {
    const after = changed(SHOP, { nodes: [{ id: 'api', data: { technology: 'Hono' } }, { id: 'mail', type: 'container', label: 'Mail', data: {} }], edges: [{ source: 'api', target: 'mail', type: 'uses' }] })
    expect(nodeOf(after, 'api')).toEqual({ ...nodeOf(SHOP, 'api')!, data: { technology: 'Hono', code: ['src/orders/**'] } })
    expect(after.nodes.map(({ id }) => id)).toEqual(['web', 'api', 'db', 'inside', 'mail'])
    expect([nodeOf(after, 'web'), nodeOf(after, 'db'), after.title]).toEqual([nodeOf(SHOP, 'web'), nodeOf(SHOP, 'db'), 'Shop'])
    expect(after.edges).toHaveLength(3)
  })

  it('takes out what it is told, with the lines and the frames it was in', () => {
    const after = changed(SHOP, {}, ['db'])
    expect(after.nodes.map(({ id }) => id)).toEqual(['web', 'api', 'inside'])
    expect(after.edges.map(({ id }) => id)).toEqual(['e1'])
    expect(nodeOf(after, 'inside')!.data.contains).toEqual(['api'])
  })

  it('knows a line by its ends when it has no id', () => {
    const after = changed(SHOP, { edges: [{ source: 'web', target: 'api', type: 'uses', label: 'places' }] })
    expect(after.edges.map(({ id, label }) => [id, label ?? null])).toEqual([['e1', 'places'], ['e2', null]])
  })

  it('puts them in a new order when it names all of them', () => {
    const ids = ['api', 'new', 'web', 'inside', 'db']
    expect(changed(SHOP, { nodes: ids.map((id) => ({ id })) }).nodes.map(({ id }) => id)).toEqual(ids)
  })
})

describe('a diagram in few words', () => {
  it('has every fact and no place', () => {
    const text = reading(KEY, SHOP)
    expect(text).toContain('- api "Order API" [container] Takes orders\n    technology: Fastify | code: src/orders/**')
    expect(text).toContain('- e1: web -> api [uses] "orders" technology: HTTPS')
    expect(text).toContain('holds api, db')
    expect(text).not.toMatch(/position|size|300/)
    expect(text.length).toBeLessThan(Diagram.toText(SHOP).length / 2)
  })

  it('of one box tells what it is joined to, and not the rest', () => {
    const text = reading(KEY, SHOP, ['db'])
    expect(text).toContain('- db "Orders"')
    expect(text).toContain('Beside it: api "Order API" [container]')
    expect(text).not.toContain('Web shop')
  })

  it('is found by the file a text names, with the boxes it names', async () => {
    fs.mkdirSync(at('.cosmo'), { recursive: true })
    const store = new Store(at('.'))
    save(store, KEY, SHOP)
    const [one] = await readingsIn(store, `Build "Orders" (\`db\`) as the diagram ${KEY} shows it.`)
    expect(one).toContain('- db "Orders"')
    expect(one).not.toContain('Web shop')
    expect(await readingsIn(store, 'Fix package.json')).toEqual([])
  })
})

it('keeps what the user drew until they have seen what agents made of it', () => {
  fs.mkdirSync(at('.cosmo'), { recursive: true })
  const store = new Store(at('.'))
  save(store, KEY, SHOP)
  expect(before(store, KEY)).toBeNull()
  for (const title of ['Once', 'Twice']) {
    keepBefore(store, KEY)
    save(store, KEY, changed(SHOP, { title }))
  }
  expect(before(store, KEY)!.title).toBe('Shop')
  forgetBefore(store, KEY)
  expect(before(store, KEY)).toBeNull()
})

it('finds the code a box names: a file, a folder, a pattern, and nothing outside the project', async () => {
  for (const file of ['src/orders/take.ts', 'node_modules/x/orders/a.ts']) write(at(file), '')
  const find = (named: string) => fileAt(at('.'), named)
  expect(await Promise.all(['src/orders/take.ts', './src/orders/take.ts:42', 'src/orders', 'src/orders/**', '**/orders/*.ts'].map(find))).toEqual(Array(5).fill('src/orders/take.ts'))
  expect(await Promise.all(['src/gone.ts', 'src/gone/**', '../x', path.resolve('package.json'), ''].map(find))).toEqual(Array(5).fill(null))
  // Neither by a pattern that leads out, nor over a link.
  write(at('secret/key.ts'), '')
  fs.symlinkSync(at('secret'), at('src/link'))
  expect(await Promise.all(['{..,x}/secret/*', '{../secret,x}/*', 'link/key.ts', 'link', 'link/*'].map((named) => fileAt(at('src'), named)))).toEqual(Array(5).fill(null))
})
