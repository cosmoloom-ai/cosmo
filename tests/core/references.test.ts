import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { find } from '../../src/cmd/command'
import * as contracts from '../../src/core/contracts'
import * as diagrams from '../../src/core/diagrams'
import * as manifest from '../../src/core/manifest'
import * as memory from '../../src/core/memory'
import * as pipeline from '../../src/core/pipeline'
import { PipelineState, Priority, ReqKind, Requirement } from '../../src/core/pipeline'
import { resourceText } from '../../src/core/resources_dir'
import * as screens from '../../src/core/screens'
import { Device } from '../../src/core/screens'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'
import { SECTIONS } from '../../src/cmd/table'

/**
 * Agents write a workspace's files by the texts that ship with the skills. Here their examples are read as the app reads them, and what
 * they name must be there.
 */
const reference = (name: string): string => resourceText(`plugins/references/${name}.md`)
const blocks = (text: string, language: string): string[] => [...text.matchAll(/```(\w*)\n([^]*?)```/g)].filter((m) => m[1] === language).map((m) => m[2]!)
const ticked = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
/** The values in backticks from `start` to the next full stop. */
const values = (text: string, start: string): string[] => {
  const at = text.indexOf(start)
  expect(at, start).toBeGreaterThanOrEqual(0)
  return ticked(text.slice(at + start.length).split(/[;.](?:\s|$)/)[0]!)
}

let dir: string
let store: Store
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  store = new Store(dir)
  store.ensure()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}

/** A command line of a text names a command and flags the program has. */
function checkCommand(line: string): void {
  const [program, ...words] = line.replace(/"[^"]*"/g, 'text').split(/\s+/)
  const { command } = find(SECTIONS, words.filter((w) => !/^[<[-]/.test(w)))
  const flags = Object.keys(command.flags ?? {}).map((name) => `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)
  expect([program, ...(line.match(/--[a-z-]+/g) ?? []).filter((flag) => !flags.includes(flag))], line).toEqual(['cosmo'])
}

describe('workspace.md', () => {
  const text = reference('workspace')
  const [requirement, task] = blocks(text, 'json') as [string, string]

  it('shows requirements the app reads as they are', () => {
    write('.cosmo/requirements.json', requirement)
    expect(pipeline.requirements(store)).toEqual(JSON.parse(requirement))
    expect(pipeline.addRequirement(store, 'Another').id).toBe('R-002')
    expect(values(text, '`kind` is')).toEqual(ReqKind.all())
    expect(values(text, '`priority` is')).toEqual(Priority.all())
    for (const priority of Priority.all()) expect(Requirement.from({ priority }).priority).toBe(priority)
  })

  it('shows tasks the app reads as they are', () => {
    write('.cosmo/tasks.json', task)
    expect(tasks.load(store)).toMatchObject(JSON.parse(task) as object[])
    expect(pipeline.uncovered([Requirement.from({ id: 'R-001' })], tasks.load(store))).toEqual([])
    expect(values(text, '\n`status`:')).toEqual(tasks.TaskStatus.ALL)
    for (const placement of values(text, '`placement`:')) expect(tasks.Placement.from(placement)).toBe(placement)
  })

  it('names commands and flags there are', () => {
    const lines = blocks(text, '').flatMap((b) => b.split('\n')).filter((line) => line.startsWith('cosmo '))
    expect(lines.length).toBeGreaterThan(4)
    lines.forEach(checkCommand)
  })

  const FILE = '{"nodes":[{"id":"a","type":"screen","label":"A"}],"edges":[]}'
  const drawn = async (key: string): Promise<boolean> => (await diagrams.list(store)).some(([k]) => k === key)
  /** What the text's list of files names → a file there, and whether the app finds what is in it. */
  const READ: Record<string, [file: string, content: string, read: () => unknown]> = {
    '.cosmo/intent.md': ['.cosmo/intent.md', 'A shop', () => pipeline.intent(store) === 'A shop'],
    '.cosmo/requirements.json': ['.cosmo/requirements.json', '[{"text":"a"}]', () => pipeline.requirements(store).length],
    '.cosmo/tasks.json': ['.cosmo/tasks.json', '[{"title":"a"}]', () => tasks.load(store).length],
    '.cosmo/pipeline.json': ['.cosmo/pipeline.json', '{"steps":{"api":{"enabled":true}}}', () => PipelineState.enabled(pipeline.state(store)).length],
    '.cosmo/manifest.json/.md': ['.cosmo/manifest.json', '{"presets":["web"]}', () => manifest.promptSection(store, 'x')],
    '.cosmo/memory/*.md': ['.cosmo/memory/decisions.md', '# Decisions', () => memory.list(store).some((n) => n.name === 'decisions')],
    '.cosmo/diagrams/<name>.json': ['.cosmo/diagrams/a.json', FILE, () => drawn('.cosmo/diagrams/a.json')],
    '.cosmo/ui/<name>.html': ['.cosmo/ui/cart.html', '<html></html>', () => (write('.cosmo/ui/screens.json', '[{"name":"cart"}]'), screens.list(store).length)],
    '.cosmo/skills/': ['.cosmo/skills/cosmo-api/SKILL.md', '', () => path.join(dir, '.cosmo/skills') === store.skillsDir()],
    'diagrams/*.cosmo.json': ['diagrams/a.cosmo.json', FILE, () => drawn('diagrams/a.cosmo.json')],
    'ux/*.cosmo.json': ['ux/a.cosmo.json', FILE, () => drawn('ux/a.cosmo.json')],
    'docs/': ['docs/architecture.md', '# A', () => pipeline.optionOutput(store, 'architecture-doc')],
    'contracts/': ['contracts/openapi.yaml', 'openapi: 3.1.0', async () => (await contracts.list(dir)).length],
  }

  it('lists files the app reads there', async () => {
    const named = blocks(text, '')[0]!.trim().split('\n').map((line) => line.split(/\s+/)[0]!)
    expect(named).toEqual(Object.keys(READ))
    for (const [name, [file, content, read]] of Object.entries(READ)) {
      write(file, content)
      expect(await read(), name).toBeTruthy()
    }
    expect(ticked(text.split('are runtime state')[0]!.split('```').at(-1)!).filter((name) => name !== '.cosmo/')).toEqual(store.readText('.gitignore').split('\n').filter((line) => line.endsWith('/')))
  })

  it('names every document the Plan writes', () => {
    const paths = pipeline.stepJobs('documents', pipeline.stepOptions('documents', 'web_app').map((o) => o.id), false).map((job) => job.kind.kind === 'file' && job.kind.path)
    expect(paths).toHaveLength(4)
    for (const file of paths) expect(text).toContain(`| \`${file}\` |`)
  })
})

describe('ux-screens.md', () => {
  const text = reference('ux-screens')

  it('shows an index the app reads as it is', () => {
    const [index] = blocks(text, 'json') as [string]
    write('.cosmo/ui/screens.json', index)
    write('.cosmo/ui/checkout.html', '<html></html>')
    expect(screens.list(store)).toEqual(JSON.parse(index))
  })

  it('gives the devices and their sizes', () => {
    const sizes = [...text.replace(/\s+/g, ' ').matchAll(/`(\w+)` \((\d+)×(\d+)/g)].map((m) => [m[1], +m[2]!, +m[3]!])
    expect(sizes).toEqual(Device.all().map((d) => [d, ...Device.size(d)]))
    for (const [, preset, device] of text.matchAll(/`(\w+)` → `(\w+)`/g)) {
      write('.cosmo/manifest.json', JSON.stringify({ presets: [preset] }))
      expect(screens.defaultDevice(store)).toBe(device)
    }
  })

  it('names links the canvas follows', () => {
    const canvas = resourceText('screens_canvas.html')
    for (const [named, read] of [['data-screen="<name>"', 'closest("[data-screen]")'], ['<a href="<name>.html">', 'closest("a[href]")'], ['action="<name>.html"', 'getAttribute("action")'], ['role="button"', '[role="button"]']] as const) {
      expect(text).toContain(named)
      expect(canvas).toContain(read)
    }
    for (const name of ['checkout-web', 'checkout-empty']) expect(screens.validName(name)).toBe(true)
  })
})

describe('api-contracts.md', () => {
  const text = reference('api-contracts')
  /** The example in the row of an extension. */
  const example = (key: string): string => {
    const row = text.split('\n').find((line) => line.includes(`| \`${key}\` |`))
    expect(row, key).toBeDefined()
    return ticked(row!.replaceAll('\\|', '/').split(' | ').at(-1)!)[0]!
  }

  it('describes contracts the app reads without a repair', async () => {
    const extensions = ['x-cosmo-requirements', 'x-cosmo-diagram', 'x-cosmo-code'].map((key) => `      ${key}: ${example(key)}\n`).join('')
    const source = "x-cosmo-source: { mode: designed, extracted: '2026-01-31', code: [src], from: [swagger.json] }\n"
    const problem = '{ description: Problem, content: { application/problem+json: { schema: { $ref: "#/components/schemas/Problem" } } } }'
    write('contracts/billing-api.yaml', `openapi: 3.1.0\ninfo: { title: Billing, version: 1.0.0 }\n${source}tags: [{ name: Bills }]\npaths:\n  /bills:\n    get:\n      tags: [Bills]\n${extensions}      x-cosmo-error-format: ${example('x-cosmo-error-format')}\n      responses:\n        '200': { description: ok }\n        4XX: { $ref: '#/components/responses/Problem' }\ncomponents:\n  responses:\n    Problem: ${problem}\n  schemas:\n    Problem:\n      type: object\n      required: [type, title, status]\n      properties: { type: { type: string }, title: { type: string }, status: { type: integer }, detail: { type: [string, 'null'] } }\n`)
    write('contracts/billing-api.asyncapi.yaml', `asyncapi: 3.0.0\ninfo: { title: Billing, version: 1.0.0 }\n${source}channels:\n  bill: { address: bills.paid, messages: { Paid: { payload: { type: object } } } }\noperations:\n  onPaid:\n      action: receive\n      channel: { $ref: '#/channels/bill' }\n${extensions}`)
    expect((await contracts.list(dir)).map((c) => [c.rel, c.spec])).toEqual([['contracts/billing-api.asyncapi.yaml', 'asyncapi'], ['contracts/billing-api.yaml', 'openapi']])
    for (const name of ['billing-api.yaml', 'billing-api.asyncapi.yaml']) {
      const [, doc] = await contracts.read(path.join(dir, 'contracts', name))
      expect([doc.repaired, doc.op_count]).toEqual([[], 1])
      expect(doc.sections[0]!.ops[0]).toMatchObject({ requirements: ['R-012', 'R-003'], diagrams: ['containers#Api', 'checkout-sequence#Api'], code: ['src/routes/orders.ts:42'] })
    }
    const [, http] = await contracts.read(path.join(dir, 'contracts/billing-api.yaml'))
    expect(http.sections[0]!.ops[0]!.responses[1]!.bodies[0]!.lines.filter((l) => l.required).map((l) => l.name)).toEqual(['type', 'title', 'status'])
  })

  it('names the files of the Plan, the rule and the command there are', () => {
    for (const id of ['openapi', 'asyncapi']) {
      write(`contracts/${id}.yaml`, `${id}: 3`)
      expect(text).toContain(`\`contracts/${id}.yaml\``)
      expect(pipeline.optionOutput(store, id)).not.toBeNull()
    }
    const [, title, code] = /"([^"]+)" \((P-[A-Z-]+)\)/.exec(text)!
    expect(manifest.rule(code!)?.title).toBe(title)
    for (const line of ticked(text).filter((s) => s.startsWith('cosmo '))) checkCommand(line)
  })
})
