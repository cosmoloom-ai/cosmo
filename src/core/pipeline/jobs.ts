/** What running a step does: one job for each thing it makes. */

import fs from 'node:fs'
import path from 'node:path'
import { Kind } from '../diagrams/kinds'
import type { Store } from '../store'
import type { Device } from '../screens'
import type { ProjectScope } from './projects'
import { type Step, optionLabel } from './steps'

export type JobKind =
  /** Draw a diagram, or bring the one of this name up to date. */
  | { kind: 'diagram'; diagram: Kind; name: string }
  /** Write a text file of the workspace. */
  | { kind: 'file'; path: string; what: Document }
  /** Decide which screens there should be; each is a job of its own then. */
  | { kind: 'screen_plan' }
  | { kind: 'screen'; title: string; description: string; device: Device }

export interface Job {
  step: Step
  /** What it makes, for the user. */
  title: string
  kind: JobKind
  /** Describe the code there is instead of designing something new. */
  from_code: boolean
  /** The project it draws; null: the workspace. */
  project: ProjectScope | null
}

/** The names of the diagrams the steps make. */
const DIAGRAM_NAMES: Record<Kind, string> = {
  'high-level': 'high-level',
  'c4-context': 'system-context',
  'c4-container': 'containers',
  'c4-component': 'components',
  microservice: 'microservices',
  dataflow: 'data-flow',
  'uml-usecase': 'use-cases',
  'uml-class': 'domain-classes',
  'uml-package': 'packages',
  'uml-component': 'modules',
  'uml-sequence': 'main-sequence',
  'uml-activity': 'main-activity',
  'uml-state': 'states',
  'uml-deployment': 'deployment',
  erd: 'data-model',
  'ux-flow': 'ux-flow',
  'nn-architecture': 'model',
  'hw-schematic': 'hardware',
  'fpga-block': 'fpga-blocks',
  freeform: 'canvas',
}

const FILES = {
  openapi: { path: 'contracts/openapi.yaml', what: 'openapi' },
  asyncapi: { path: 'contracts/asyncapi.yaml', what: 'asyncapi' },
  'architecture-doc': { path: 'docs/architecture.md', what: 'architecture' },
  'standards-doc': { path: 'docs/standards.md', what: 'standards' },
  'security-doc': { path: 'docs/security.md', what: 'security' },
  'test-plan': { path: 'docs/test-plan.md', what: 'test-plan' },
} as const

export type Document = (typeof FILES)[keyof typeof FILES]['what']

const fileOf = (id: string): { path: string; what: Document } | null => (Object.hasOwn(FILES, id) ? FILES[id as keyof typeof FILES] : null)
const projectDiagram = (project: ProjectScope, kind: Kind): string => `${project.id}-${DIAGRAM_NAMES[kind]}`

function kindOf(id: string): JobKind | null {
  const diagram = Kind.fromId(id)
  if (diagram) return { kind: 'diagram', diagram, name: DIAGRAM_NAMES[diagram] }
  if (id === 'screens') return { kind: 'screen_plan' }
  const file = fileOf(id)
  return file && { kind: 'file', ...file }
}

/** The jobs that make what was picked for a step. */
export const stepJobs = (step: Step, picks: readonly string[], fromCode: boolean): Job[] =>
  picks.flatMap((id) => {
    const kind = kindOf(id)
    return kind ? [{ step, title: optionLabel(id), kind, from_code: fromCode, project: null }] : []
  })

/** The jobs that draw the diagrams picked for a project. */
export const projectJobs = (project: ProjectScope, picks: readonly string[], fromCode: boolean): Job[] =>
  picks.flatMap((id) => {
    const diagram = Kind.fromId(id)
    if (!diagram) return []
    return [{ step: 'architecture', title: `${project.name} · ${optionLabel(id)}`, kind: { kind: 'diagram', diagram, name: projectDiagram(project, diagram) }, from_code: fromCode, project }]
  })

/** The key of a diagram a step made. */
export const diagramKey = (name: string): string => `.cosmo/diagrams/${name}.json`

/** What was made: the key of a diagram, or the path of a file. */
export type Output = { kind: 'diagram' | 'file'; value: string }

const diagramOutput = (store: Store, name: string): Output | null =>
  fs.existsSync(path.join(store.diagramsDir(), `${name}.json`)) ? { kind: 'diagram', value: diagramKey(name) } : null

/** What an option of a project made, when it is there. */
export function projectOutput(store: Store, project: ProjectScope, id: string): Output | null {
  const kind = Kind.fromId(id)
  return kind && diagramOutput(store, projectDiagram(project, kind))
}

/** What an option of a step made, when it is there. Screens have a page of their own. */
export function optionOutput(store: Store, id: string): Output | null {
  const kind = kindOf(id)
  if (kind?.kind === 'diagram') return diagramOutput(store, kind.name)
  if (kind?.kind !== 'file') return null
  const file = path.join(path.dirname(store.root()), kind.path)
  return fs.existsSync(file) ? { kind: 'file', value: file } : null
}
