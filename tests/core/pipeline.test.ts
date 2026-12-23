import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderSettings } from '../../src/core/config'
import { Kind } from '../../src/core/diagrams/kinds'
import * as i18n from '../../src/core/i18n'
import * as manifest from '../../src/core/manifest'
import { Manifest, Project } from '../../src/core/manifest'
import * as pipeline from '../../src/core/pipeline'
import { Interview, type Job, PipelineState, Priority, type ProjectScope, ProjectType, ReqKind, Requirement, Step } from '../../src/core/pipeline'
import { mergeRequirements } from '../../src/core/pipeline/requirements'
import { digest } from '../../src/core/pipeline/state'
import { resourceText, resourcesDir } from '../../src/core/resources_dir'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'

const complete = vi.hoisted(() => vi.fn<(settings: unknown, model: string, prompt: string, cwd: string) => Promise<string>>())
vi.mock('../../src/core/providers', () => ({ complete }))

let dir: string
let store: Store
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  store = new Store(dir)
  store.ensure()
  i18n.setLocale('en')
  complete.mockReset()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const req = (id: string, text: string, more: Partial<Requirement> = {}): Requirement => ({ ...Requirement.default(), id, text, ...more })
const file = (rel: string): string => fs.readFileSync(path.join(dir, rel), 'utf8')
const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}
const ids = (): string[] => pipeline.requirements(store).map((r) => r.id)

describe('answers', () => {
  it.each([
    ['a fence', '```json\n[{"text":"a","priority":"should"}]\n```'],
    ['brackets in the words', 'Done [see below], as in R[1]:\n[{"text":"a [b] {c}"}]\nAsk if [unclear].'],
    ['a list inside an object', '{"requirements":[{"text":"a"}]}'],
  ])('with %s are read', (_, reply) => expect(pipeline.applyRequirements(store, reply)).toBe(1))

  it.each([
    ['] no array here [', 'no JSON array in the reply'], ['Done] see [the list', 'no JSON array'], ['nothing', 'no JSON array'], ['[1, 2]', 'no JSON array'],
    ['[{"text": "cut o', 'not valid JSON'],
  ])('%j are an error', (reply, message) => expect(() => pipeline.applyRequirements(store, reply)).toThrow(message))

  it('without the object asked for are an error', () => {
    expect(() => pipeline.applyAnalysis(store, '} no object here {')).toThrow('no JSON object in the reply')
    expect(() => pipeline.applyAnalysis(store, '{"intent":" ","requirements":[]}')).toThrow('empty')
    expect(() => pipeline.parseQuestions('[{"question":" "}]')).toThrow('no questions')
  })

  const yaml = 'openapi: 3.1.0\npaths: {}'
  const page = '# Plan\n\nRun:\n\n```\nmake\n```\n\nThen:\n\n```sh\nls\n```\n\nDone.'
  it.each([
    [`\`\`\`yaml\n${yaml}\n\`\`\``, yaml],
    [`Here is the contract:\n\`\`\`yaml\n${yaml}\n\`\`\`\nTell me what to change.`, yaml],
    [`\`\`\`yaml\n${yaml}`, yaml],
    [`\`\`\`markdown\n${page}\n\`\`\``, page],
    [page, page],
    [`Intro of the text:\n\`\`\`js\nx()\n\`\`\``, `Intro of the text:\n\`\`\`js\nx()\n\`\`\``],
    [`- goal\n\`\`\`\na\n\`\`\``, `- goal\n\`\`\`\na\n\`\`\``],
  ])('%j become the document alone', (reply, text) => expect(pipeline.cleanText(reply)).toBe(`${text}\n`))
})

describe('requirements', () => {
  it('are read as agents write them', () => {
    expect(Requirement.from({ id: 'R-1', kind: 'Non-functional', priority: "Won't", text: 'a', acceptance: ['x', 'y', 3] })).toEqual({ id: 'R-1', kind: 'non_functional', priority: 'wont', text: 'a', acceptance: 'x\ny\n3' })
    expect(Requirement.from({ id: 7, kind: 'quantum', priority: 'Should have', text: null })).toEqual({ id: '7', kind: 'functional', priority: 'should', text: '', acceptance: '' })
  })

  it('keep their ids when they are made again', () => {
    const existing = [req('R-001', 'The system shall export reports as PDF', { acceptance: 'opens' }), req('R-002', 'The system shall send email alerts')]
    const merged = mergeRequirements(existing, [
      req('R-002', 'The system shall send email alerts to the account owner'),
      req('', 'The system shall export reports as pdf.'),
      req('', 'The system shall support dark mode'),
      req('R-001', 'The system shall log every sign-in attempt'),
      req('', 'THE SYSTEM shall support dark mode!'),
    ])
    expect(merged.map((r) => [r.id, r.text.slice(17)])).toEqual([
      ['R-002', 'send email alerts to the account owner'], ['R-001', 'export reports as pdf.'], ['R-003', 'support dark mode'], ['R-004', 'log every sign-in attempt'],
    ])
    expect(merged[1]!.acceptance).toBe('opens')
  })

  it('that differ by a word are not the same', () => {
    const search = 'The response time of the product search shall stay under 200 ms at the 95th percentile'
    const drafts = [search, search.replace('search', 'checkout'), search.replace('200', '900')].map((text) => req('', text))
    expect(mergeRequirements([], drafts).map((r) => r.id)).toEqual(['R-001', 'R-002', 'R-003'])
    const roles = ['create', 'delete'].map((verb, i) => req(`R-00${i + 1}`, `The admin shall ${verb} user accounts in the web console of the shop`))
    expect(mergeRequirements(roles, [{ ...roles[1]!, id: '' }]).map((r) => r.id)).toEqual(['R-002'])
  })

  it('never get an id that was used, by a task either', () => {
    pipeline.updateRequirements(store, (all) => all.push(req('R-002', 'a'), req('FR-12', 'b'), req('REQ-20261222', 'c')))
    tasks.add(store, { ...tasks.Task.new_('t', ''), requirements: ['R-014'] })
    expect(pipeline.addRequirement(store, ' d ')).toMatchObject({ id: 'R-015', text: 'd', kind: 'functional', priority: 'must' })
    pipeline.applyRequirements(store, '[{"text":"e"},{"text":"b"}]')
    expect(ids()).toEqual(['R-016', 'FR-12'])
  })

  it('typed twice are there once', () => {
    const first = pipeline.addRequirement(store, 'The system shall print')
    expect(pipeline.addRequirement(store, 'The system shall print. ')).toEqual(first)
    expect(ids()).toEqual(['R-001'])
  })

  it('stay when an answer has none, or the file is damaged', () => {
    pipeline.addRequirement(store, 'a')
    expect(() => pipeline.applyRequirements(store, '[]')).toThrow('no requirements in the reply')
    expect(ids()).toEqual(['R-001'])
    fs.writeFileSync(store.path('requirements.json'), '[{"id":')
    expect(() => pipeline.addRequirement(store, 'b')).toThrow('not valid JSON')
    expect(fs.readdirSync(store.root()).some((f) => f.startsWith('requirements.json.corrupt-'))).toBe(true)
  })

  it('are written in one form', () => {
    pipeline.addRequirement(store, 'Çok "iyi"')
    const [written] = JSON.parse(store.readText('requirements.json')) as object[]
    expect(Object.entries(written!)).toEqual([['id', 'R-001'], ['kind', 'functional'], ['priority', 'must'], ['text', 'Çok "iyi"'], ['acceptance', '']])
  })

  it('without a task are listed, but not what is left out on purpose', () => {
    const reqs = [req('R-001', 'a'), req('R-002', 'b'), req('R-003', 'c', { priority: 'wont' })]
    expect(pipeline.uncovered(reqs, [{ ...tasks.Task.new_('t', ''), requirements: ['R-001'] }])).toEqual(['R-002'])
  })
})

describe('the interview', () => {
  it('is kept until it is done', () => {
    expect(pipeline.interview(store)).toEqual(Interview.default())
    const questions = pipeline.parseQuestions(`Sure:\n[${'{"question":"Who?","suggestion":"Shops"},'.repeat(9)}{"question":""}]`)
    expect(questions).toHaveLength(8)
    pipeline.saveInterview(store, { idea: 'An ERP', questions: [{ ...questions[0]!, answer: 'Small ones' }] })
    expect(pipeline.interview(store)).toEqual({ idea: 'An ERP', questions: [{ question: 'Who?', suggestion: 'Shops', answer: 'Small ones' }] })
    expect(pipeline.intentPrompt({ idea: ' An ERP ', questions: [...pipeline.interview(store).questions, questions[1]!] }, 'P')).toMatch(
      /## Description\nAn ERP\n\n## Answers\n- Q: Who\?\n {2}A: Small ones\n- Q: Who\?\n {2}A: \(no answer; leave it open\)\n\nP$/)
    pipeline.clearInterview(store)
    pipeline.clearInterview(store)
    expect(fs.existsSync(store.path('interview.json'))).toBe(false)
  })
})

describe('tasks', () => {
  it('are merged into the board without doubles', () => {
    const old = tasks.add(store, { ...tasks.Task.new_('Create the login page', ''), requirements: ['R-001'] })
    const reply = JSON.stringify([
      { title: 'Create the login page', detail: 'x', requirements: ['R-001', 'R-004'] }, { title: 'Add password reset', requirements: 'R-002' }, { title: ' ' }, { title: 'Add password reset', detail: 'by mail' },
      { title: 'Create the API endpoint that lists the orders' }, { title: 'Create the API endpoint that exports the orders' },
    ])
    expect(pipeline.applyTasks(store, reply, false)).toEqual({ added: 3, merged: 2 })
    const [login, reset, ...rest] = tasks.load(store)
    expect(login).toMatchObject({ id: old.id, detail: 'x', requirements: ['R-001', 'R-004'], placement: 'worktree' })
    expect(reset).toMatchObject({ title: 'Add password reset', detail: 'by mail', requirements: ['R-002'], placement: 'main', status: 'todo' })
    expect(rest.map((t) => t.created - reset!.created)).toEqual([1, 2])
    expect(reset!.created).toBeGreaterThan(login!.created)
    expect(pipeline.applyTasks(store, '[]', true)).toEqual({ added: 0, merged: 0 })
    expect(tasks.load(store)).toHaveLength(4)
  })

  it('come with what done means, and wait for each other without a circle', () => {
    const old = tasks.add(store, tasks.Task.new_('Set up the database', ''))
    pipeline.applyTasks(store, JSON.stringify([
      { title: 'Show the cart', criteria: ['The total is right', ' '], after: ['Store the cart', 'Set up the database', 'Nothing of the kind'] },
      { title: 'Store the cart', criteria: 'It survives a restart', after: ['Show the cart'] },
      { title: 'Set up the database', criteria: ['It starts empty'] },
    ]), true)
    const [database, show, store_] = tasks.load(store)
    expect(database).toMatchObject({ id: old.id, criteria: [{ text: 'It starts empty', met: false }], needs: [] })
    expect(show).toMatchObject({ criteria: [{ text: 'The total is right', met: false }], needs: [store_!.id, old.id] })
    expect(store_).toMatchObject({ criteria: [{ text: 'It survives a restart', met: false }], needs: [] })
  })

  it('of an agent at work keep their text', () => {
    tasks.add(store, { ...tasks.Task.new_('Fix it', ''), status: 'doing' })
    pipeline.applyTasks(store, '[{"title":"fix it","detail":"new"}]', true)
    expect(tasks.load(store)[0]!.detail).toBe('')
  })

  it('are asked for by what is missing', () => {
    const p = pipeline.tasksPrompt('I', 'P\n', [req('R-001', 'a')], [{ ...tasks.Task.new_('Old', ''), requirements: ['R-001', 'R-002'], status: 'done' }], '\nD\n')
    expect(p).toMatch(/## Intent\nI\n\nP\n\n## Requirements\n\[\n {2}\{\n {4}"id": "R-001",[^]*\]\n\nD\n\n## Tasks that already exist\n.*\n- Old \[R-001, R-002\] \(done\)\n$/)
    expect(pipeline.tasksPrompt('I', 'P', [], [], '')).toMatch(/\[\]\n$/)
  })
})

describe('the steps', () => {
  const needed = (type: ProjectType): string[] => pipeline.stepOptions('architecture', type).filter((o) => o.need === 'recommended').map((o) => o.id)

  it('choose diagrams by the type of project, as the skills do', () => {
    const rows = new Map(resourceText('plugins/references/diagram-selection.md').split('\n').flatMap((line) => {
      const [, id, cells] = /^\| .*?\(`([\w-]+)`(?:, by [\w-]+)?\) \|(.*)\|$/.exec(line) ?? []
      return id ? [[id, cells!.split('|').map((c) => c.trim()[0]!)] as const] : []
    }))
    const letters = { recommended: 'R', optional: 'O', unusual: '—' }
    for (const [i, type] of ProjectType.all().entries()) {
      const options = pipeline.stepOptions('architecture', type)
      expect(options.map((o) => o.id).sort()).toEqual([...rows.keys()].sort())
      for (const { id, need } of options) expect([type, id, rows.get(id)![i]]).toEqual([type, id, letters[need]])
      const needs = options.map((o) => 'rou'.indexOf(o.need[0]!))
      expect(needs).toEqual([...needs].sort())
    }
    for (const type of ['fpga', 'embedded'] as const) expect(needed(type)).not.toContain('high-level')
    expect(needed('web_app')).toEqual(['high-level', 'c4-context', 'c4-container', 'uml-usecase', 'uml-class', 'erd', 'uml-sequence', 'uml-deployment'])
    // It is one diagram, whichever of the two steps draws it.
    const [here, there] = (['architecture', 'database'] as const).map((step) => pipeline.stepJobs(step, ['erd'], true)[0]!.kind)
    expect(here).toEqual(there)
  })

  it('have a text for everything, and their skills are there', () => {
    const keys = [...Step.all().map(Step.key), ...ProjectType.all().map(ProjectType.key), ...ReqKind.all().map(ReqKind.key), ...Priority.all().map(Priority.key)]
    for (const key of keys) expect(i18n.t(key)).not.toBe(key)
    const options = new Set(Step.all().flatMap((step) => pipeline.stepOptions(step, 'web_app').map((o) => o.id)))
    for (const id of options) for (const text of [pipeline.optionLabel(id), pipeline.optionDesc(id)]) expect(text).not.toMatch(/^(dkind|stepitem)\./)
    const plugins = path.join(resourcesDir(), 'plugins')
    const skills = fs.readdirSync(plugins).flatMap((p) => (fs.existsSync(path.join(plugins, p, 'skills')) ? fs.readdirSync(path.join(plugins, p, 'skills')) : []))
    expect(skills).toEqual(expect.arrayContaining(Step.all().flatMap(Step.skills)))
  })

  it('keep their state on disk', () => {
    expect(pipeline.state(store).steps.size).toBe(0)
    pipeline.updateState(store, (st) => {
      PipelineState.projectMut(st, 'web').picks = ['erd']
      PipelineState.projectMut(st, 'api')
      PipelineState.stepMut(st, 'documents').enabled = true
      PipelineState.stepMut(st, 'architecture').picks = []
    })
    expect(JSON.parse(store.readText('pipeline.json'))).toEqual({
      steps: { architecture: { enabled: false, picks: [], ran_from: '', ran_at: 0 }, documents: { enabled: true, picks: null, ran_from: '', ran_at: 0 } },
      project_type: null, projects: { api: { project_type: null, picks: null }, web: { project_type: null, picks: ['erd'] } }, reqs_from: '', tasks_from: '', analysis_dismissed: false, analysed_at: 0,
    })
    expect(store.readText('pipeline.json')).toMatch(/"architecture"[^]*"documents"[^]*"api"[^]*"web"/)
    const st = pipeline.state(store)
    expect([PipelineState.enabled(st), PipelineState.picks(st, 'architecture', 'web_app'), PipelineState.picks(st, 'api', 'web_app')]).toEqual([['documents'], [], ['openapi']])
  })

  it('read what a newer Cosmo wrote', () => {
    fs.writeFileSync(store.path('pipeline.json'), '{"steps":{"api":{"enabled":true,"picks":"all"},"holograms":{}},"project_type":"quantum","projects":{"a":{"project_type":"ml"}}}')
    const st = pipeline.state(store)
    expect([[...st.steps], st.project_type, [...st.projects]]).toEqual([[['api', { enabled: true, picks: null, ran_from: '', ran_at: 0 }]], null, [['a', { project_type: 'ml', picks: null }]]])
  })

  it('know when they are out of date', () => {
    const fresh = (): string[] => {
      const st = pipeline.state(store)
      return [pipeline.requirementsFresh(store, st), pipeline.tasksFresh(store, st), pipeline.stepFresh(store, st, 'api')]
    }
    expect(fresh()).toEqual(['new', 'new', 'new'])
    pipeline.saveIntent(store, 'A shop')
    pipeline.applyRequirements(store, '[{"text":"a"}]')
    pipeline.applyTasks(store, '[{"title":"b"}]', true)
    pipeline.markRan(store, 'api')
    expect(fresh()).toEqual(['up_to_date', 'up_to_date', 'up_to_date'])
    pipeline.saveIntent(store, 'A bigger shop')
    expect(fresh()).toEqual(['update', 'up_to_date', 'update'])
    pipeline.addRequirement(store, 'c')
    expect(fresh()).toEqual(['update', 'update', 'update'])
  })

  it('compare their sources by a digest that stays the same', () => {
    expect(['', 'a', 'foobar'].map(digest)).toEqual(['cbf29ce484222325', 'af63dc4c8601ec8c', '85944171f73967e8'])
    const exact = (text: string): string => [...Buffer.from(text)].reduce((h, b) => ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn, 0xcbf29ce484222325n).toString(16).padStart(16, '0')
    for (const text of ['Ödeme → 1', 'x'.repeat(1000), '[{"id":"R-001"}]']) expect(digest(text)).toBe(exact(text))
  })
})

describe('the projects of a workspace', () => {
  const two = (): Manifest => ({ ...Manifest.default(), projects: [Project.new('Web', 'apps/web', ['web'], []), Project.new('Gateware', 'fpga', ['fpga'], [])] })
  const state = (): PipelineState => pipeline.state(store)

  it('draw their own diagrams', () => {
    const m = two()
    expect(pipeline.scopesFrom({ ...m, projects: m.projects.slice(0, 1) }, state(), [])).toEqual([])
    const scopes = pipeline.scopesFrom(m, state(), [])
    expect(scopes).toEqual([{ id: 'web', name: 'Web', paths: ['apps/web'], ptype: 'web_app' }, { id: 'gateware', name: 'Gateware', paths: ['fpga'], ptype: 'fpga' }])
    const fpga = scopes[1]!
    expect(PipelineState.projectPicks(state(), fpga)).toContain('fpga-block')
    expect(PipelineState.workspacePicks(state(), 'web_app', scopes)).toEqual(['high-level', 'c4-context', 'uml-deployment'])
    expect(PipelineState.workspacePicks(state(), 'web_app', [])).toContain('uml-sequence')
    expect(pipeline.workspaceOptions('fpga').slice(0, 4).map((o) => o.need)).toEqual(['recommended', 'recommended', 'recommended', 'unusual'])
    expect(pipeline.projectJobs(fpga, ['fpga-block', 'screens'], true)).toEqual([
      { step: 'architecture', title: `Gateware · ${i18n.t(Kind.key('fpga-block'))}`, kind: { kind: 'diagram', diagram: 'fpga-block', name: 'gateware-fpga-blocks' }, from_code: true, project: fpga },
    ])
    pipeline.updateState(store, (st) => void Object.assign(PipelineState.projectMut(st, 'gateware'), { project_type: 'embedded', picks: ['uml-state'] }))
    const chosen = pipeline.scopesFrom(m, state(), [])[1]!
    expect([chosen.ptype, PipelineState.projectPicks(state(), chosen)]).toEqual(['embedded', ['uml-state']])
  })

  it('are found in the folders when the manifest names none', async () => {
    for (const f of ['a/fw/platformio.ini', 'b/fw/platformio.ini']) write(f, '')
    expect((await pipeline.projectScopes(store, dir)).map((p) => [p.id, p.paths, p.ptype])).toEqual([['fw', ['a/fw'], 'embedded'], ['fw-2', ['b/fw'], 'embedded']])
    expect(await pipeline.projectType(store, dir)).toBe('embedded')
    manifest.save(store, two())
    expect((await pipeline.projectScopes(store, dir)).map((p) => p.id)).toEqual(['web', 'gateware'])
    expect(await pipeline.projectType(store, dir)).toBe('web_app')
    pipeline.updateState(store, (st) => void (st.project_type = 'game'))
    expect(await pipeline.projectType(store, dir)).toBe('game')
    expect(await pipeline.projectType(new Store(path.join(dir, 'none')), path.join(dir, 'none'))).toBe('web_app')
  })
})

describe('prompts', () => {
  it('carry the platform and the rules of the manifest', () => {
    pipeline.saveIntent(store, 'An ERP for small companies')
    pipeline.updateRequirements(store, (all) => all.push(req('R-001', 'x', { priority: 'wont' })))
    expect(pipeline.platformSection(store)).toContain('Do not assume a platform')
    expect(pipeline.designContext(store)).toMatch(/^### Intent\nAn ERP for small companies\n\n### Requirements\n- R-001 \[Wont\] x\n\nDo not assume/)
    manifest.save(store, Manifest.fromPresets(['web']))
    const context = pipeline.designContext(store)
    expect(context).toMatch(/\n### Target platform\n.*\*\*Web\*\*[^]*\n### Manifest\n[^]*\n#### Whole workspace\n[^]*P-HEX/)
    expect(context).not.toMatch(/^## /m)
    const p = pipeline.platformSection(store)
    for (const prompt of [pipeline.requirementsPrompt('x', p, '', []), pipeline.tasksPrompt('x', p, [], [], ''), pipeline.interviewPrompt('x', p), pipeline.intentPrompt(Interview.default(), p)]) expect(prompt).toContain('**Web**')
    expect(pipeline.interviewPrompt('x', p)).toContain('do not ask about it')
    expect(pipeline.interviewPrompt('x', 'Do not assume')).not.toContain('do not ask about it')
    expect(pipeline.requirementsPrompt('x', p, 'RULES', pipeline.requirements(store))).toMatch(/## Current requirements\n.*\n\[\n {2}\{\n {4}"id": "R-001"[^]*RULES\n$/)
  })
})

describe('jobs', () => {
  const settings = ProviderSettings.default('claude_code')
  const run = (job: Job): Promise<pipeline.Ran> => pipeline.runJob(store, dir, settings, job)
  const job = (step: Step, pick: string, fromCode = false): Job => pipeline.stepJobs(step, [pick], fromCode)[0]!
  const answer = (reply: string): void => void complete.mockImplementation(() => Promise.resolve(reply))
  const asked = (): string => complete.mock.calls.at(-1)![2]

  it('are one for each pick', () => {
    expect(pipeline.stepJobs('documents', ['test-plan', 'nonsense', 'toString'], true)).toEqual([{ step: 'documents', title: 'Test plan', kind: { kind: 'file', path: 'docs/test-plan.md', what: 'test-plan' }, from_code: true, project: null }])
    expect(job('ui_design', 'screens').kind).toEqual({ kind: 'screen_plan' })
    const names = Kind.all().map((k) => (job('architecture', k).kind as { name: string }).name)
    expect(new Set(names).size).toBe(Kind.all().length)
  })

  it('write documents, and what they made is found', async () => {
    const api = job('api', 'openapi')
    expect(pipeline.optionOutput(store, 'openapi')).toBeNull()
    answer('```yaml\nopenapi: 3.1.0\n```')
    expect(await run(api)).toEqual({ more: [], warnings: [] })
    expect(file('contracts/openapi.yaml')).toBe('openapi: 3.1.0\n')
    expect(complete.mock.calls[0]).toEqual([settings, 'default', expect.stringMatching(/OpenAPI 3\.1 YAML[^]*Design from the intent[^]*Return ONLY the YAML, no commentary\.\n\n## Project\n### Intent/), dir])
    await run({ ...api, from_code: true })
    expect(asked()).toMatch(/Describe the system as the code[^]*Update this existing version; keep what is still right:\nopenapi: 3\.1\.0\n\n\n## Project/)
    expect(pipeline.optionOutput(store, 'openapi')).toEqual({ kind: 'file', value: path.join(dir, 'contracts/openapi.yaml') })
    answer(' ')
    await expect(run(api)).rejects.toThrow('empty')
    expect(pipeline.optionOutput(store, 'screens')).toBeNull()
  })

  it('leave alone what someone changed meanwhile', async () => {
    write('docs/security.md', 'mine')
    complete.mockImplementation(() => {
      write('docs/security.md', 'mine, longer')
      return Promise.resolve('# Theirs')
    })
    await expect(run(job('documents', 'security-doc'))).rejects.toThrow('security.md was changed meanwhile')
    expect(file('docs/security.md')).toBe('mine, longer')
  })

  it('draw a diagram of one project on the platform', async () => {
    manifest.save(store, Manifest.fromPresets(['web']))
    const scope: ProjectScope = { id: 'shop', name: 'Shop', paths: ['apps/shop'], ptype: 'web_app' }
    const draw = pipeline.projectJobs(scope, ['ux-flow'], false)[0]!
    answer('{"nodes":[{"id":"a","type":"screen","label":"Cart","data":{"platform":"mobile"}}],"edges":[]}')
    expect((await run(draw)).warnings).toEqual([expect.stringMatching(/^Shop · .*: 1 screen/)])
    expect(asked()).toContain('one project of the workspace: "Shop" (project type web_app), in `apps/shop/`')
    expect(pipeline.projectOutput(store, scope, 'ux-flow')).toEqual({ kind: 'diagram', value: '.cosmo/diagrams/shop-ux-flow.json' })
    expect(JSON.parse(file('.cosmo/diagrams/shop-ux-flow.json'))).toMatchObject({ title: draw.title, meta: { project: 'shop' }, nodes: [{ data: { platform: 'web' } }] })
    await run(draw)
    expect(asked()).toContain('Request: bring it up to date with the intent')
    expect(pipeline.optionOutput(store, 'ux-flow')).toBeNull()
  })

  it('plan the screens, then design each', async () => {
    manifest.save(store, Manifest.fromPresets(['web']))
    answer('[{"title":"Giriş","description":"with email","device":"mobile"},{"title":" "},{"title":"Orders","device":"watch"}]')
    const { more } = await run(job('ui_design', 'screens'))
    expect(asked()).toContain('"device":"web"}]')
    expect(more.map((j) => [j.title, j.step, j.kind])).toEqual([
      ['Giriş', 'ui_design', { kind: 'screen', title: 'Giriş', description: 'with email', device: 'web' }], ['Orders', 'ui_design', { kind: 'screen', title: 'Orders', description: '', device: 'web' }],
    ])
    answer('```html\n<!DOCTYPE html><html><body>Get the mobile app</body></html>\n```')
    expect((await run(more[0]!)).warnings).toEqual([expect.stringMatching(/^Giriş: .*"mobile app"/)])
    expect(screens.list(store)).toMatchObject([{ name: 'giris', title: 'Giriş', prompt: 'with email', device: 'web' }])
    screens.setPositions(store, [['giris', 5, 6]])
    await run(more[0]!)
    expect(asked()).toContain('Revise this screen')
    expect(screens.list(store)).toMatchObject([{ name: 'giris', x: 5, y: 6 }])
  })

  it('change a screen from when names lost their Turkish letters', async () => {
    screens.save(store, { ...screens.Screen.default(), name: 'giri', title: 'Giriş' }, '<html>old</html>')
    answer('<html>new</html>')
    await run({ ...job('ui_design', 'screens'), title: 'Giriş', kind: { kind: 'screen', title: 'Giriş', description: '', device: 'web' } })
    expect(screens.list(store).map((s) => s.name)).toEqual(['giri'])
    expect(file('.cosmo/ui/giri.html')).toBe('<html>new</html>')
  })
})

describe('the analysis of a project', () => {
  it('is offered once, for code without an intent', async () => {
    write('docs/readme.md', '')
    expect(await pipeline.offerAnalysis(store, dir)).toBe(false)
    write('src/main.go', '')
    expect(await pipeline.offerAnalysis(store, dir)).toBe(true)
    pipeline.updateState(store, (st) => void (st.analysis_dismissed = true))
    expect(await pipeline.offerAnalysis(store, dir)).toBe(false)
    pipeline.updateState(store, (st) => void (st.analysis_dismissed = false))
    const reply = 'Here {it} is: {"intent":" A shop ","requirements":[{"text":"The system shall sell"},{"text":""}]}'
    expect(pipeline.applyAnalysis(store, reply)).toBe(1)
    expect([pipeline.intent(store), ids(), pipeline.requirementsFresh(store, pipeline.state(store))]).toEqual(['A shop', ['R-001'], 'up_to_date'])
    pipeline.saveIntent(store, '')
    pipeline.updateRequirements(store, (all) => all.splice(0))
    expect(await pipeline.offerAnalysis(store, dir)).toBe(false)
  })

  it('does not replace what the user wrote meanwhile', () => {
    pipeline.saveIntent(store, 'Mine')
    expect(pipeline.applyAnalysis(store, '{"intent":"Theirs"}')).toBe(0)
    expect(pipeline.intent(store)).toBe('Mine')
  })
})
