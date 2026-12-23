/** Runs a job of the design flow: asks the agent and saves what it made. */

import fs from 'node:fs/promises'
import path from 'node:path'
import type { ProviderSettings } from '../config'
import * as diagrams from '../diagrams'
import * as platform from '../manifest/platform'
import { slug } from '../model'
import * as screens from '../screens'
import { Device, Screen } from '../screens'
import { type Store, replaceFile } from '../store'
import { str } from '../util/fields'
import { designContext } from './context'
import { type Document, type Job, type JobKind, diagramKey } from './jobs'
import type { ProjectScope } from './projects'
import { cleanText, jsonArray } from './reply'

export interface Ran {
  /** The jobs that follow: a plan of screens becomes one for each. */
  more: Job[]
  /** For the user: what strays from the manifest's platform. */
  warnings: string[]
}

type JobOf<K extends JobKind['kind']> = Extract<JobKind, { kind: K }>

interface Run {
  store: Store
  root: string
  job: Job
  context: string
  platforms: platform.Platform[]
  ask: (prompt: string) => Promise<string>
}

export async function runJob(store: Store, root: string, settings: ProviderSettings, job: Job): Promise<Ran> {
  const { complete } = await import('../providers')
  const ask = (prompt: string): Promise<string> => complete(settings, 'default', prompt, root)
  const run: Run = { store, root, job, context: designContext(store), platforms: platform.platforms(store), ask }
  const { kind } = job
  switch (kind.kind) {
    case 'diagram':
      return drawDiagram(run, kind)
    case 'file':
      return writeDocument(run, kind)
    case 'screen_plan':
      return planScreens(run)
    case 'screen':
      return designScreen(run, kind)
  }
}

/** A file as it was before the agent was asked, which takes minutes: one that someone changed meanwhile is left alone. */
async function before(file: string): Promise<{ text: string | null; check: () => Promise<void> }> {
  const read = (): Promise<string | null> => fs.readFile(file, 'utf8').catch(() => null)
  const text = await read()
  return {
    text,
    check: async () => {
      if ((await read()) !== text) throw new Error(`${path.basename(file)} was changed meanwhile and left as it is; run this again`)
    },
  }
}

const codeNote = (fromCode: boolean): string =>
  fromCode
    ? 'Describe the system as the code in the current folder implements it today (read it; do not change anything). Do not invent parts the code does not have.'
    : 'Design from the intent and requirements below. If code already exists in the current folder, stay consistent with it.'

// ---- diagrams ----------------------------------------------------------------

async function drawDiagram({ store, job, context, platforms, ask }: Run, { diagram, name }: JobOf<'diagram'>): Promise<Ran> {
  const key = diagramKey(name)
  const file = diagrams.pathOf(store, key)
  const old = await before(file)
  const existing = old.text === null ? null : await diagrams.read(file)
  const request = job.from_code
    ? 'the system as the code implements it today (read the code; describe, do not redesign)'
    : existing
      ? 'bring it up to date with the intent and requirements below'
      : ''
  const consistent = job.from_code ? '' : '\nIf code already exists in the current folder, stay consistent with it.\n'
  const reply = await ask(diagrams.prompt(diagram, request, context + consistent + (job.project ? scopeNote(job.project) : ''), existing))
  const d = diagrams.parseReply(reply, diagram)
  if (!d.title.trim()) d.title = job.title
  // The list of diagrams groups them by project.
  if (job.project) d.meta = { ...(typeof d.meta === 'object' ? d.meta : {}), project: job.project.id }
  const warning = platform.Fit.warning(platform.fitDiagram(d, platforms, platform.fromKey(key)), platforms)
  await old.check()
  diagrams.save(store, key, d)
  return { more: [], warnings: warning ? [`${job.title}: ${warning}`] : [] }
}

/** Keeps an agent to one project of the workspace. */
const scopeNote = ({ name, ptype, paths }: ProjectScope): string => `
### Scope
This diagram is of one project of the workspace: "${name}" (project type ${ptype}), in ${paths.map((p) => `\`${p}/\``).join(', ')}. Read and draw only that project; other projects of the workspace appear only as external systems where this one talks to them.
`

// ---- contracts and documents -------------------------------------------------

const DOCUMENTS: Record<Document, { format: 'YAML' | 'Markdown'; task: string }> = {
  openapi: {
    format: 'YAML',
    task: 'Write the HTTP API contract as OpenAPI 3.1 YAML: every operation with operationId, a summary, request and response schemas, error responses as RFC 9457 problem+json, and `x-cosmo-requirements` listing the requirement ids it serves.',
  },
  asyncapi: {
    format: 'YAML',
    task: 'Write the event / WebSocket API contract as AsyncAPI 3.0 YAML: channels, messages with payload schemas, and `x-cosmo-requirements` on each operation.',
  },
  architecture: {
    format: 'Markdown',
    task: 'Write the architecture description (ISO/IEC/IEEE 42010 style, short): stakeholders and concerns, the main views (refer to the diagrams in .cosmo/diagrams when they exist), key decisions as small ADRs (context, decision, consequences), risks.',
  },
  standards: {
    format: 'Markdown',
    task: 'Decide which engineering, security and regulatory standards apply to this project (for example ISO/IEC 25010, OWASP ASVS, WCAG 2.2, GDPR/KVKK, IEC 62304, ISO 26262, PCI DSS) and write, for each: why it applies, the concrete obligations, and the gaps. Only standards that really apply.',
  },
  security: {
    format: 'Markdown',
    task: 'Write a security analysis: assets and trust boundaries, a STRIDE threat model over the main flows, the OWASP Top 10 items that matter here, and concrete mitigations ordered by risk.',
  },
  'test-plan': {
    format: 'Markdown',
    task: 'Write a short test plan: what is critical and must be tested (business rules, data integrity, security and money paths, public APIs, complex algorithms), how (unit, integration, end-to-end), and which requirement each test verifies. Do not plan tests for trivial code.',
  },
}

async function writeDocument({ root, job, context, ask }: Run, { path: rel, what }: JobOf<'file'>): Promise<Ran> {
  const file = path.join(root, rel)
  const old = await before(file)
  const { format, task } = DOCUMENTS[what]
  const revise = old.text ? `\n\nUpdate this existing version; keep what is still right:\n${old.text}` : ''
  const text = cleanText(await ask(`${task}\n\n${codeNote(job.from_code)}\n\nReturn ONLY the ${format}, no commentary.${revise}\n\n## Project\n${context}\n`))
  if (!text.trim()) throw new Error('the reply was empty')
  await old.check()
  replaceFile(file, text)
  return { more: [], warnings: [] }
}

// ---- screens -----------------------------------------------------------------

const MAX_SCREENS = 6

async function planScreens({ store, job, context, platforms, ask }: Run): Promise<Ran> {
  const usual = screens.defaultDevice(store)
  const reply = await ask(`List the key screens of this product's user interface (at most ${MAX_SCREENS}), one per main user task.
${codeNote(job.from_code)}

Return ONLY a JSON array, no prose:
[{"title":"Sign in","description":"what the screen shows and does","device":"${usual}"}]
\`device\` is where the screen runs: "web" (a site or web app in a browser), "desktop" (a desktop application), "tablet" or "mobile" (a phone app); the product's platform is ${usual} unless the project says otherwise.
If the product has no user interface, return [].

## Project
${context}
`)
  const planned = jsonArray(reply).map((f) => ({ title: str(f.title, '').trim(), description: str(f.description, ''), device: Device.fromId(str(f.device, '').trim().toLowerCase()) ?? usual }))
  const more = planned.filter((p) => p.title).slice(0, MAX_SCREENS).map(({ title, description, device }): Job => ({
    ...job,
    title,
    // A phone's layout for a web product is a slip of the plan, not a choice.
    kind: { kind: 'screen', title, description, device: platform.deviceFor(device, platforms) },
  }))
  return { more, warnings: [] }
}

async function designScreen({ store, job, context, platforms, ask }: Run, { title, description, device }: JobOf<'screen'>): Promise<Ran> {
  const all = screens.list(store)
  // Names lost the Turkish letters once; a screen from then is changed, not made a second time.
  const known = all.find((s) => s.name === slug(title)) ?? all.find((s) => s.name === screens.nameFor(title))
  const name = known?.name ?? screens.nameFor(title)
  const old = await before(screens.htmlPath(store, name))
  const what = job.from_code ? `${title}: recreate this screen faithfully from the code. ${description}` : `${title}: ${description}`
  const html = screens.extractHtml(await ask(screens.prompt(what, device, context, old.text, all.filter((s) => s !== known))))
  await old.check()
  screens.save(store, { ...(known ?? Screen.default()), name, title, prompt: description, device }, html)
  const warning = platform.checkHtml(html, device, platforms)
  return { more: [], warnings: warning ? [`${title}: ${warning}`] : [] }
}
