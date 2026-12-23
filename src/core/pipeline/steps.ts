/** The optional steps of the design flow and what each can make for a kind of project. */

import { Kind } from '../diagrams/kinds'
import { t } from '../i18n'
import type { Preset } from '../manifest/catalog'

const STEPS = {
  architecture: { key: 'step.architecture', skills: ['cosmo-architecture', 'cosmo-uml', 'cosmo-erd', 'cosmo-cloudarch'] },
  database: { key: 'step.database', skills: ['cosmo-erd'] },
  api: { key: 'step.api', skills: ['cosmo-api'] },
  ui_design: { key: 'step.ui', skills: ['cosmo-ux'] },
  documents: { key: 'step.docs', skills: ['cosmo-standards', 'cosmo-security', 'cosmo-design-review'] },
} as const

export type Step = keyof typeof STEPS

const ALL_STEPS = Object.keys(STEPS) as Step[]

export const Step = {
  all: (): readonly Step[] => ALL_STEPS,
  key: (step: Step): string => STEPS[step].key,
  skills: (step: Step): readonly string[] => STEPS[step].skills,
}

/** What a project is, for picking diagrams, with the key of its name. The order is that of the columns below. */
const TYPES = {
  web_app: 'ptype.web',
  microservices: 'ptype.microservices',
  mobile: 'ptype.mobile',
  desktop: 'ptype.desktop',
  api: 'ptype.api',
  library: 'ptype.library',
  cli: 'ptype.cli',
  data_pipeline: 'ptype.data',
  serverless: 'ptype.serverless',
  embedded: 'ptype.embedded',
  fpga: 'ptype.fpga',
  ml: 'ptype.ml',
  game: 'ptype.game',
} as const

export type ProjectType = keyof typeof TYPES

const ALL_TYPES = Object.keys(TYPES) as ProjectType[]

export const ProjectType = {
  all: (): readonly ProjectType[] => ALL_TYPES,
  key: (type: ProjectType): string => TYPES[type],
  fromPreset: (preset: Preset): ProjectType => (preset === 'web' ? 'web_app' : preset),
}

/** Whether projects of this type have a user interface to design. */
export const hasUi = (type: ProjectType): boolean => ['web_app', 'mobile', 'desktop', 'game'].includes(type)

export type Need = 'recommended' | 'optional' | 'unusual'

/** Something a step can make: a kind of diagram, or an item of its own (`openapi`, `screens`, `architecture-doc`…). */
export interface StepOption {
  id: string
  need: Need
}

/** How much each type of project needs a diagram: R(ecommended), O(ptional) or - (unusual). The design skills read the same table. */
const DIAGRAMS: readonly (readonly [Kind, string])[] = [
  ['high-level', 'RRRRO--RRO-RR'],
  ['c4-context', 'RRRRROOOROOOO'],
  ['c4-container', 'RRROR--RR--R-'],
  ['c4-component', 'OOOOR------O-'],
  ['microservice', '-R--O--OO---O'],
  ['dataflow', 'OOO-O--RORRR-'],
  ['uml-usecase', 'RRRRO-O-OO-OO'],
  ['uml-class', 'ROORORO--O-OR'],
  // Also a step of its own, for who wants the data model alone.
  ['erd', 'ROOOR--OO--O-'],
  ['uml-package', 'O-ORORRO-OOOO'],
  ['uml-component', 'OOOROOOO-ROOR'],
  ['uml-sequence', 'RRRRRROORRROO'],
  ['uml-activity', 'OOOOOORROOORO'],
  ['uml-state', 'OOROOOO-ORR-R'],
  ['uml-deployment', 'RROOR--RRRORO'],
  ['nn-architecture', '-------O-O-RO'],
  ['hw-schematic', '---------RO--'],
  ['fpga-block', '---------OR--'],
]

/** Views of a whole system rather than of the inside of one project. */
const SYSTEM_VIEWS: readonly string[] = ['high-level', 'c4-context', 'uml-deployment']

const recommend = (...ids: string[]): StepOption[] => ids.map((id) => ({ id, need: 'recommended' }))
const offer = (...ids: string[]): StepOption[] => ids.map((id) => ({ id, need: 'optional' }))

const NEEDS: readonly Need[] = ['recommended', 'optional', 'unusual']
const byNeed = (options: StepOption[]): StepOption[] => options.sort((a, b) => NEEDS.indexOf(a.need) - NEEDS.indexOf(b.need))

/** What a step can make for a type of project, what it needs first. */
export function stepOptions(step: Step, type: ProjectType): StepOption[] {
  switch (step) {
    case 'architecture': {
      const column = ALL_TYPES.indexOf(type)
      return byNeed(DIAGRAMS.map(([id, needs]) => ({ id, need: NEEDS['RO-'.indexOf(needs[column]!)]! })))
    }
    case 'database':
      return [...recommend('erd'), ...offer('dataflow')]
    case 'api':
      return [...recommend('openapi'), ...offer('asyncapi')]
    case 'ui_design':
      return recommend('screens', 'ux-flow')
    case 'documents':
      return [...recommend('architecture-doc', 'standards-doc', 'security-doc'), ...offer('test-plan')]
  }
}

/** The ids of what a type of project needs. */
export const recommended = (step: Step, type: ProjectType): string[] => stepOptions(step, type).flatMap((o) => (o.need === 'recommended' ? [o.id] : []))

/** The architecture options of a workspace with several projects: the views of the whole system; the rest is for each project. */
export const workspaceOptions = (type: ProjectType): StepOption[] =>
  byNeed(stepOptions('architecture', type).map(({ id }) => ({ id, need: SYSTEM_VIEWS.includes(id) ? 'recommended' : 'unusual' })))

/** The views of the whole system that one of the projects needs. */
export const systemViews = (types: readonly ProjectType[]): string[] => SYSTEM_VIEWS.filter((id) => types.some((type) => recommended('architecture', type).includes(id)))

/** The key of an option's name; its description has `.desc` at the end. */
export const optionKey = (id: string): string => {
  const kind = Kind.fromId(id)
  return kind ? Kind.key(kind) : `stepitem.${id}`
}

export const optionLabel = (id: string): string => t(optionKey(id))
export const optionDesc = (id: string): string => t(`${optionKey(id)}.desc`)
