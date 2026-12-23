import { root as sandbox } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { Diagram } from '../../src/core/diagrams/model'
import { Store } from '../../src/core/store'
import { Emitter } from '../../src/core/util/emitter'
import type { App } from '../../src/main/app'
import { DiagramJobs } from '../../src/main/diagram_jobs'
import { diagramsFeature } from '../../src/main/features/diagrams'
import type { DiagramFile, DiagramInfo } from '../../src/shared/diagrams'

vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {}, shell: {}, app: {} }))

const FLOW = { version: 1, kind: 'freeform', title: 'Flow', nodes: [{ id: 'a', type: 'box', label: 'A', position: { x: 0, y: 0 } }, { id: 'b', type: 'box', label: 'B', position: { x: 300, y: 0 } }], edges: [{ id: 'a-b', source: 'a', target: 'b', type: 'arrow' }] }
const KEY = '.cosmo/diagrams/flow.json'
let count = 0
let root = ''
let store: Store
let feature: ReturnType<typeof diagramsFeature>
const events = new Emitter<{ change: { domain: string; ids: string[] } }>()

beforeEach(() => {
  root = path.join(sandbox, `diagrams-${count++}`)
  fs.mkdirSync(path.join(root, '.cosmo/diagrams'), { recursive: true })
  fs.writeFileSync(path.join(root, KEY), JSON.stringify(FLOW))
  store = new Store(root)
  feature = diagramsFeature({ workspaces: { get: () => ({ root, ws: { store, events } }) }, settings: { get: () => ({}) } } as unknown as App)
})
const text = (): string => fs.readFileSync(path.join(root, KEY), 'utf8')
const read = async (): Promise<DiagramFile> => (await feature.call.read({ root, key: KEY }))!

it('saves over the version it was made from, and never over a change of somebody else', async () => {
  const { diagram, version } = await read()
  const saved = feature.call.save({ root, key: KEY }, { ...diagram, title: 'Mine' }, version)
  expect(saved).toMatchObject({ key: KEY })
  expect(JSON.parse(text()).title).toBe('Mine')
  fs.writeFileSync(path.join(root, KEY), JSON.stringify({ ...FLOW, title: 'An agent' }))
  const refused = feature.call.save({ root, key: KEY }, { ...diagram, title: 'Mine again' }, 'version' in saved ? saved.version : null)
  expect(refused).toMatchObject({ changed: { diagram: { title: 'An agent' } } })
  expect(JSON.parse(text()).title).toBe('An agent')
})

it('says that a file is gone instead of making it again, until the user wants it back', async () => {
  const { diagram, version } = await read()
  fs.rmSync(path.join(root, KEY))
  expect(feature.call.save({ root, key: KEY }, diagram, version)).toEqual({ changed: null })
  expect(await feature.call.read({ root, key: KEY })).toBeNull()
  feature.call.replace({ root, key: KEY }, diagram)
  expect((await read()).diagram.title).toBe('Flow')
})

it('lists files with what is wrong with them, and reads only those that changed', async () => {
  fs.writeFileSync(path.join(root, '.cosmo/diagrams/broken.json'), '{ no')
  fs.writeFileSync(path.join(root, '.cosmo/diagrams/other.json'), '{"name": "x"}')
  const updates: DiagramInfo[][] = []
  const stop = feature.live.list.open(root, (update) => { if ('set' in update) updates.push(update.set) })
  await vi.waitFor(() => expect(updates).toHaveLength(1))
  expect(updates[0]!.find(({ key }) => key === KEY)).toMatchObject({ title: 'Flow', kind: 'freeform', boxes: 2, links: 1, faults: 0, error: null })
  expect(updates[0]!.find(({ key }) => key.endsWith('broken.json'))?.error).toBeTruthy()
  expect(updates[0]!.find(({ key }) => key.endsWith('other.json'))?.error).toContain('not a Cosmo diagram')
  events.emit('change', { domain: 'tasks', ids: ['.cosmo/tasks/x.json'] })
  fs.writeFileSync(path.join(root, KEY), JSON.stringify({ ...FLOW, title: 'Renamed by hand' }))
  events.emit('change', { domain: 'design', ids: [KEY] })
  await vi.waitFor(() => expect(updates.at(-1)!.find(({ key }) => key === KEY)?.title).toBe('Renamed by hand'))
  expect(updates).toHaveLength(2)
  stop()
})

it('renames, duplicates, deletes and brings back', async () => {
  await feature.call.rename({ root, key: KEY }, 'Ödeme akışı')
  const copy = await feature.call.duplicate({ root, key: KEY })
  expect(copy).not.toBe(KEY)
  const before = text()
  const held = feature.call.remove({ root, key: KEY })
  expect(fs.existsSync(path.join(root, KEY))).toBe(false)
  feature.call.restore({ root, key: KEY }, held)
  expect(text()).toBe(before)
  expect((await feature.call.read({ root, key: copy }))!.diagram.title).toContain('Ödeme akışı')
})

it('keeps notes for an agent, and marks which it got', () => {
  const at = { root, key: KEY }
  const id = feature.call.addNote(at, 'a', ' Split this ')
  feature.call.addNote(at, null, 'All of it')
  feature.call.notesSent(at, [id])
  const [first] = JSON.parse(fs.readFileSync(path.join(root, '.cosmo/worktrees/diagram-notes.json'), 'utf8'))[KEY]
  expect(first).toMatchObject({ on: 'a', text: 'Split this' })
  expect(first.sent).toBeGreaterThan(0)
  feature.call.editNote(at, id, 'Split it in two')
  feature.call.editNote(at, id, '')
  expect(JSON.parse(fs.readFileSync(path.join(root, '.cosmo/worktrees/diagram-notes.json'), 'utf8'))[KEY]).toHaveLength(1)
})

it('puts an agent\'s answer on what the user did while it worked', async () => {
  let answer = (_: string): void => {}
  const asked: string[] = []
  const jobs = new DiagramJobs(() => store, (_root, prompt) => new Promise((resolve) => { asked.push(prompt); answer = resolve }))
  await jobs.add(root, { do: 'change', key: KEY, request: 'Name the boxes', focus: ['a'] })
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  expect(asked[0]).toContain('Name the boxes')
  expect(jobs.of(root)[0]!.state).toBe('working')
  fs.writeFileSync(path.join(root, KEY), JSON.stringify({ ...FLOW, nodes: [{ ...FLOW.nodes[0], position: { x: 0, y: 480 } }, FLOW.nodes[1]] }))
  answer(`\`\`\`json\n${JSON.stringify({ ...FLOW, nodes: [{ ...FLOW.nodes[0], label: 'Orders' }, FLOW.nodes[1], { id: 'c', type: 'box', label: 'C' }] })}\n\`\`\``)
  await vi.waitFor(() => expect(jobs.of(root)[0]!.state).toBe('done'))
  const { nodes } = Diagram.from(JSON.parse(text()))
  expect(nodes.find(({ id }) => id === 'a')).toMatchObject({ label: 'Orders', position: { x: 0, y: 480 } })
  expect(nodes.map(({ id }) => id)).toContain('c')
})

it('does not use the answer of a job that was stopped, and goes on after one that failed', async () => {
  const answers: { resolve: (text: string) => void; reject: (error: Error) => void }[] = []
  const jobs = new DiagramJobs(() => store, () => new Promise((resolve, reject) => answers.push({ resolve, reject })))
  await jobs.add(root, { do: 'draw', kinds: ['erd', 'uml-class', 'freeform'], subject: 'Shop' })
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  jobs.drop(root, [jobs.of(root)[0]!.id])
  answers[0]!.resolve(JSON.stringify({ kind: 'erd', title: 'Shop', nodes: [{ id: 'x', type: 'entity', label: 'X' }], edges: [] }))
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[1]!.reject(new Error('no agent'))
  await vi.waitFor(() => expect(answers).toHaveLength(3))
  answers[2]!.resolve(JSON.stringify(FLOW))
  await vi.waitFor(() => expect(jobs.of(root).map(({ state }) => state)).toEqual(['failed', 'done']))
  expect(jobs.of(root)[0]!.error).toBe('no agent')
  expect(fs.readdirSync(path.join(root, '.cosmo/diagrams')).filter((name) => name.includes('erd'))).toEqual([])
})
