import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as diagrams from '../../src/core/diagrams'
import { arrangeAll } from '../../src/core/diagrams/layout'
import * as manifest from '../../src/core/manifest'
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

/** The answer an agent gave for a real project's data model (cut down): every column says `"fk": true` or `false`. */
const ERD_REPLY = `Here it is {as asked}:
{"version": 1, "kind": "erd", "title": "Bulut ERP – Veri Modeli (çok kiracılı)", "nodes": [
{"id": "tenants", "type": "entity", "label": "tenants", "description": "Kiracı şirket (R-001).", "data": {"tech": "PostgreSQL", "columns": [{"name": "id", "type": "uuid", "pk": true, "fk": false, "nullable": false}, {"name": "code", "type": "varchar(50) unique", "pk": false, "fk": false}, {"name": "tax_office", "type": "varchar(100)", "nullable": true}]}},
{"id": "iam_users", "type": "entity", "label": "iam_users", "data": {"columns": [{"name": "id", "type": "uuid", "pk": true}, {"name": "tenant_id", "type": "uuid", "pk": false, "fk": true, "nullable": false}]}},
{"id": "iam_roles", "type": "entity", "label": "iam_roles", "data": {"columns": [{"name": "id", "type": "uuid", "pk": true}, {"name": "tenant_id", "type": "uuid", "fk": {"table": "tenants", "column": "id"}}, {"name": "version", "type": "integer", "default": 0, "unique": null}]}}],
"edges": [{"id": "e1", "source": "tenants", "target": "iam_users", "type": "relationship", "label": "kullanıcıları", "data": {"sourceCardinality": "1", "targetCardinality": "0..*"}},
{"id": "e1", "source": "tenants", "target": "iam_roles", "type": "relationship", "label": "rolleri"}]}
Hope {this} helps.`

describe('an agent’s answer', () => {
  it('is read with its flags, objects and numbers, and saved like any other diagram', async () => {
    const d = diagrams.parseReply(ERD_REPLY, 'erd')
    const columns = (id: string): diagrams.Column[] => diagrams.Diagram.node(d, id)!.data.columns!
    expect(d.title).toBe('Bulut ERP – Veri Modeli (çok kiracılı)')
    expect(columns('tenants')[0]).toMatchObject({ pk: true })
    expect(columns('tenants')[0]!.fk ?? null).toBeNull()
    expect(columns('tenants')[2]!.nullable).toBe(true)
    // a flag without a target is still a foreign key
    expect(columns('iam_users')[1]!.fk).toBe('')
    expect(diagrams.columnsToText(columns('iam_users').slice(1))).toBe('tenant_id uuid FK')
    expect(columns('iam_roles')[1]!.fk).toBe('tenants.id')
    expect(columns('iam_roles')[2]!.default).toBe('0')
    expect(new Set(d.edges.map((e) => e.id)).size).toBe(2)
    expect(diagrams.problems(d)).toEqual([])
    const key = diagrams.save(store, '.cosmo/diagrams/data-model.json', arrangeAll(d))
    const [[listed, read]] = (await diagrams.list(store)) as [[string, diagrams.Diagram]]
    expect(listed).toBe(key)
    expect(read.nodes).toHaveLength(3)
  })

  it('is forced into the rules of the kind that was asked for', () => {
    const reply = 'Sure! {"kind":"x","nodes":[{"id":"z","type":"zone","label":"VPC","data":{"contains":["a"]}},{"id":"a","type":"bogus"},{"id":"a","type":"service"}],"edges":[{"source":"a","target":"missing"}]}'
    const d = diagrams.parseReply(reply, 'microservice')
    expect(d.kind).toBe('microservice')
    expect(d.nodes[1]!.type).toBe('service')
    expect(d.nodes[1]!.id).not.toBe(d.nodes[2]!.id)
    expect(d.edges).toEqual([])
    expect(diagrams.parentMap(d).get('a')).toBe('z')
  })

  it('may stand in a code block, after closing marks, with braces and quotes in its texts', () => {
    expect(diagrams.parseReply('}} ``` ] {"nodes":[{"id":"a","type":"service"}]} } ```', 'high-level').nodes).toHaveLength(1)
    const d = diagrams.parseReply('```json\n{"nodes":[{"id":"a","type":"service","label":"\\"{x}\\" }"}]}\n```\n{"nodes":[]}', 'high-level')
    expect(d.nodes[0]!.label).toBe('"{x}" }')
  })

  it.each([
    ['I cannot do that.', 'no JSON object in the reply'],
    ['{"nodes":[{"id":"a","type":"serv', 'the reply is not valid JSON'],
    ['{"nodes":[]}', 'the diagram has no nodes'],
    ['{"error":"none"}', 'not a Cosmo diagram'],
    ['{'.repeat(100_000), 'the reply is not valid JSON'],
  ])('that is none says why: %.40s', (reply, message) => {
    expect(() => diagrams.parseReply(reply, 'high-level')).toThrow(message)
  })

  it('a sequence diagram may still be empty', () => {
    expect(diagrams.parseReply('{"nodes":[]}', 'uml-sequence').kind).toBe('uml-sequence')
  })
})

describe('the prompt', () => {
  it('names the kind’s types and leaves the platform to the project', () => {
    const text = diagrams.prompt('ux-flow', '  ', 'Target platform: web', null)
    expect(text).toContain('kind ux-flow')
    expect(text).toContain('Subject: the whole system')
    const { nodes, edges } = diagrams.Kind.rules('ux-flow')
    expect(text).toContain(`- node types: ${nodes.join(', ')}\n- edge types: ${edges.join(', ')}`)
    expect(text).toContain('the platform is the target platform of the project context: never assume mobile or web on your own')
    expect(text.trimEnd()).toMatch(/## Project context\nTarget platform: web$/)
  })

  it('gives the diagram to change, and its example is one', () => {
    const d = small()
    const text = diagrams.prompt('high-level', 'add a cache', '', d)
    expect(text).toContain('Request: add a cache')
    expect(text).toContain(diagrams.Diagram.toText(d))
    const example = text.split('\n').find((l) => l.startsWith('{"version"'))!
    expect(diagrams.Diagram.from(JSON.parse(example)).kind).toBe('high-level')
  })
})

describe('files', () => {
  it('are Cosmo’s own first, then those of the skills; others are left out', async () => {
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

it('screens without a platform take the project’s; one that someone set stays', async () => {
  store.ensure()
  manifest.save(store, manifest.Manifest.fromPresets(['web']))
  const flow = diagram('ux-flow', [node('a', 'screen'), node('b', 'screen', { platform: 'mobile' }), node('c', 'action')])
  diagrams.save(store, '.cosmo/diagrams/ux-flow.json', flow)
  const [[, d]] = (await diagrams.list(store)) as [[string, diagrams.Diagram]]
  expect(d.nodes.map((n) => n.data.platform)).toEqual(['web', 'mobile', undefined])
})

it('a saved drawing keeps its places', async () => {
  const d = fixture('data-flow-placed')
  const key = diagrams.save(store, 'diagrams/data-flow.cosmo.json', d)
  expect((await diagrams.read(diagrams.pathOf(store, key))).nodes.map((n) => n.position)).toEqual(d.nodes.map((n) => n.position))
})
