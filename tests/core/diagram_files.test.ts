import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as diagrams from '../../src/core/diagrams'
import { Store } from '../../src/core/store'
import { diagram, edge, fixture, node } from './util/diagram'
import { useTemp } from './util/temp'

const temp = useTemp()
let store: Store
beforeEach(() => {
  store = new Store(temp.at('project'))
})

const small = (title = 'Orders'): diagrams.Diagram => ({ ...diagram('high-level', [node('api', 'service'), node('db', 'database')], [edge('api', 'db', 'uses')]), title })
const inProject = (...names: string[]): string => temp.at('project', ...names)

describe('files', () => {
  it('are Cosmo’s own first, then those of the project; others are left out', async () => {
    diagrams.save(store, '.cosmo/diagrams/b.json', small('B'))
    diagrams.save(store, '.cosmo/diagrams/a.json', small('A'))
    diagrams.save(store, 'diagrams/system.cosmo.json', small('S'))
    diagrams.save(store, 'ux/flow.cosmo.json', small('F'))
    temp.write(inProject('diagrams', 'package.json'), '{}')
    temp.write(inProject('diagrams', 'notes.cosmo.json'), '{"title": "no diagram"}')
    temp.write(inProject('.cosmo', 'diagrams', 'broken.json'), '{"nodes": [')
    temp.write(inProject('.cosmo', 'diagrams', '.hidden.json'), JSON.stringify(small()))
    fs.mkdirSync(inProject('.cosmo', 'diagrams', 'folder.json'))
    expect((await diagrams.list(store)).map(([key]) => key)).toEqual(['.cosmo/diagrams/a.json', '.cosmo/diagrams/b.json', 'diagrams/system.cosmo.json', 'ux/flow.cosmo.json'])
    expect(await diagrams.list(new Store(temp.at('nothing')))).toEqual([])
  })

  it('of a kind Cosmo does not know yet are shown, and keep it', async () => {
    temp.write(inProject('.cosmo', 'diagrams', 'mind.json'), JSON.stringify({ version: 2, kind: 'mind-map', title: 'M', nodes: [{ id: 'a', type: 'idea', label: 'A', glow: 1 }], edges: [] }))
    const [[key, d]] = (await diagrams.list(store)) as [[string, diagrams.Diagram]]
    diagrams.save(store, key, d)
    expect(JSON.parse(temp.read(inProject(key)))).toMatchObject({ version: 2, kind: 'mind-map', nodes: [{ type: 'idea', glow: 1 }] })
  })

  it('without a title take the one of their file, in any language', async () => {
    temp.write(inProject('diagrams', 'ödeme-akışı.cosmo.json'), `\ufeff${JSON.stringify({ kind: 'high-level', nodes: [] })}`)
    expect((await diagrams.read(inProject('diagrams', 'ödeme-akışı.cosmo.json'))).title).toBe('Ödeme akışı')
  })

  it('too large to be one are refused', async () => {
    fs.mkdirSync(inProject(), { recursive: true })
    fs.writeFileSync(inProject('big.json'), '')
    fs.truncateSync(inProject('big.json'), 17 * 1024 * 1024)
    await expect(diagrams.read(inProject('big.json'))).rejects.toThrow('is too large')
  })

  it('are written only when something changed', () => {
    const key = diagrams.save(store, diagrams.newKey(store, 'Order service'), small())
    const file = diagrams.pathOf(store, key)
    fs.utimesSync(file, 1000, 1000)
    diagrams.save(store, key, small())
    expect(fs.statSync(file).mtimeMs).toBe(1_000_000)
    diagrams.save(store, key, small('Other'))
    expect(fs.statSync(file).mtimeMs).toBeGreaterThan(1_000_000)
    diagrams.delete_(store, key)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('a new one never takes the place of another', () => {
    const keys = ['Sipariş akışı', 'Sipariş akışı', 'siparis-akisi'].map((name) => diagrams.save(store, diagrams.newKey(store, name), small(name)))
    expect(keys).toEqual(['siparis-akisi', 'siparis-akisi-2', 'siparis-akisi-3'].map((n) => `.cosmo/diagrams/${n}.json`))
    expect(JSON.parse(temp.read(inProject(keys[0]!)))).toMatchObject({ title: 'Sipariş akışı' })
  })

  it('with the old extension move to the new one, over no other file', () => {
    const old = (name: string): string => temp.write(inProject('diagrams', name), JSON.stringify(small('old')))
    old('a.orqen.json')
    expect(diagrams.save(store, 'diagrams/a.orqen.json', small('new'))).toBe('diagrams/a.cosmo.json')
    old('a.orqen.json')
    expect(diagrams.save(store, 'diagrams/a.orqen.json', small('second'))).toBe('diagrams/a-2.cosmo.json')
    expect(fs.readdirSync(inProject('diagrams')).sort()).toEqual(['a-2.cosmo.json', 'a.cosmo.json'])
    expect(JSON.parse(temp.read(inProject('diagrams', 'a.cosmo.json')))).toMatchObject({ title: 'new' })
  })

  it('stay in the workspace', () => {
    for (const key of ['../x.json', '/etc/x.json', 'diagrams/../../x.json', '..\\x.json', 'C:\\x.json', 'c:x.json', './x.json', 'a//b.json', '']) expect(() => diagrams.pathOf(store, key), key).toThrow('bad diagram path')
    expect(diagrams.pathOf(store, 'diagrams/a.cosmo.json')).toBe(path.join(inProject(), 'diagrams', 'a.cosmo.json'))
  })
})

it('a saved drawing keeps its places', async () => {
  const d = fixture('data-flow-placed')
  const key = diagrams.save(store, 'diagrams/data-flow.cosmo.json', d)
  expect((await diagrams.read(diagrams.pathOf(store, key))).nodes.map((n) => n.position)).toEqual(d.nodes.map((n) => n.position))
})
