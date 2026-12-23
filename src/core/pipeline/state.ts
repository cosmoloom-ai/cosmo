/** Where the design flow stands (`.cosmo/pipeline.json`): the steps in use, what the user picked, and what each part was made from. */

import type { Store } from '../store'
import { bool, fields, mapOf, num, str, strs } from '../util/fields'
import type { ProjectScope } from './projects'
import { ProjectType, Step, recommended, systemViews } from './steps'

export interface StepState {
  enabled: boolean
  /** The options the user chose; null: the recommended ones. */
  picks: string[] | null
  /** Digest of the sources at the last run; empty: it never ran. */
  ran_from: string
  ran_at: number
}

/** The architecture step for one project of the workspace. */
export interface ProjectPlan {
  /** The user's choice; null: as its preset says. */
  project_type: ProjectType | null
  picks: string[] | null
}

export interface PipelineState {
  steps: Map<Step, StepState>
  project_type: ProjectType | null
  /** By the project's id. */
  projects: Map<string, ProjectPlan>
  /** Digest of the intent the requirements were derived from. */
  reqs_from: string
  /** Digest of the requirements the tasks were made from. */
  tasks_from: string
  /** The user does not want the offer to analyse the project. */
  analysis_dismissed: boolean
  analysed_at: number
}

const picksOf = (v: unknown): string[] | null => (Array.isArray(v) ? strs(v) : null)
const typeOf = (v: unknown): ProjectType | null => (typeof v === 'string' ? (ProjectType.all().find((t) => t === v) ?? null) : null)

const StepState = {
  default: (): StepState => ({ enabled: false, picks: null, ran_from: '', ran_at: 0 }),
  from: (raw: unknown): StepState => {
    const f = fields(raw)
    return { enabled: bool(f.enabled, false), picks: picksOf(f.picks), ran_from: str(f.ran_from, ''), ran_at: num(f.ran_at, 0) }
  },
}

export const ProjectPlan = {
  default: (): ProjectPlan => ({ project_type: null, picks: null }),
  from: (raw: unknown): ProjectPlan => {
    const f = fields(raw)
    return { project_type: typeOf(f.project_type), picks: picksOf(f.picks) }
  },
}

export const PipelineState = {
  from: (raw: unknown): PipelineState => {
    const f = fields(raw)
    const steps = mapOf(StepState.from)(f.steps)
    return {
      steps: new Map(Step.all().flatMap((s) => (steps.has(s) ? [[s, steps.get(s)!]] : []))),
      project_type: typeOf(f.project_type),
      projects: mapOf(ProjectPlan.from)(f.projects),
      reqs_from: str(f.reqs_from, ''),
      tasks_from: str(f.tasks_from, ''),
      analysis_dismissed: bool(f.analysis_dismissed, false),
      analysed_at: num(f.analysed_at, 0),
    }
  },

  step: (st: PipelineState, step: Step): StepState => st.steps.get(step) ?? StepState.default(),
  /** The step to change, added when it is not there. */
  stepMut: (st: PipelineState, step: Step): StepState => added(st.steps, step, StepState.default),
  projectMut: (st: PipelineState, id: string): ProjectPlan => added(st.projects, id, ProjectPlan.default),
  /** The steps in use. */
  enabled: (st: PipelineState): Step[] => Step.all().filter((s) => st.steps.get(s)?.enabled),

  /** What a step makes: what the user picked, else what such a project needs. */
  picks: (st: PipelineState, step: Step, type: ProjectType): string[] => st.steps.get(step)?.picks ?? recommended(step, type),
  /** The workspace's own architecture diagrams. Each of several projects draws its own, so they start with the views of the whole system. */
  workspacePicks: (st: PipelineState, type: ProjectType, projects: readonly ProjectScope[]): string[] =>
    projects.length ? (st.steps.get('architecture')?.picks ?? systemViews(projects.map((p) => p.ptype))) : PipelineState.picks(st, 'architecture', type),
  projectPicks: (st: PipelineState, project: ProjectScope): string[] => st.projects.get(project.id)?.picks ?? recommended('architecture', project.ptype),
}

function added<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key)
  if (!value) map.set(key, (value = make()))
  return value
}

const FILE = 'pipeline.json'

export const state = (store: Store): PipelineState => store.readJson(FILE, PipelineState.from)

/** Changes the state as it is on disk now. */
export function updateState(store: Store, change: (state: PipelineState) => void): void {
  store.updateJson(FILE, PipelineState.from, (st) => {
    change(st)
    st.steps = new Map(Step.all().flatMap((s) => (st.steps.has(s) ? [[s, st.steps.get(s)!]] : [])))
    st.projects = new Map([...st.projects].sort(([a], [b]) => (a < b ? -1 : 1)))
  })
}

/** A short name for a text (FNV-1a, 64 bits). Kept on disk to tell whether a source changed, so it stays the same for good. */
export function digest(text: string): string {
  let high = 0xcbf29ce4
  let low = 0x84222325
  // The prime is 2^40 + 0x1b3: two halves of 32 bits stay exact in a number.
  for (const byte of Buffer.from(text)) {
    low = (low ^ byte) >>> 0
    const product = low * 0x1b3
    high = (Math.imul(high, 0x1b3) + Math.floor(product / 0x100000000) + (low << 8)) >>> 0
    low = product >>> 0
  }
  return high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0')
}
