import path from 'node:path'
import * as manifest from '../../core/manifest'
import { detect, type Detected } from '../../core/manifest/scan'
import { platforms } from '../../core/manifest/platform'
import * as pipeline from '../../core/pipeline'
import { type Output, PipelineState, type ProjectScope, ProjectType, Step } from '../../core/pipeline'
import type { Store } from '../../core/store'
import * as tasks from '../../core/tasks'
import type { PlanState, PlanStep, StepScope } from '../../shared/plan'

/** What the folders of a workspace say: looked at once, and again when asked. */
export class Folders {
  private readonly found = new Map<string, Promise<Detected>>()
  private readonly code = new Map<string, Promise<boolean>>()

  of(root: string): Promise<Detected> {
    return this.kept(this.found, root, () => detect(root, () => false))
  }

  /** Whether there is code to start from. */
  haveCode(root: string): Promise<boolean> {
    return this.kept(this.code, root, () => pipeline.hasCode(root))
  }

  private kept<T>(all: Map<string, Promise<T>>, root: string, look: () => Promise<T>): Promise<T> {
    let known = all.get(root)
    if (!known) all.set(root, (known = look()))
    return known
  }

  forget(root: string): void {
    this.found.delete(root)
    this.code.delete(root)
  }
}

export async function planState(store: Store, folders: Folders): Promise<PlanState> {
  const st = pipeline.state(store)
  const m = manifest.load(store)
  const [intent, requirements, all] = [pipeline.intent(store), pipeline.requirements(store), tasks.load(store)]
  const root = path.dirname(store.root())
  const found = await folders.of(root)
  const scopes = pipeline.scopesFrom(m, st, m.projects.length ? [] : found.projects)
  const type = typeOf(st, m, found)
  const isEmpty = !intent.trim() && !requirements.length
  const code = await folders.haveCode(root)
  return {
    intent, interview: pipeline.interview(store), requirements, uncovered: pipeline.uncovered(requirements, all),
    fresh: { requirements: pipeline.requirementsFresh(store, st), tasks: pipeline.tasksFresh(store, st) },
    steps: Step.all().map((id) => stepOf(store, st, id, type, scopes)), projects: scopes.map(({ id, name }) => ({ id, name })), platforms: platforms(store),
    ui: scopes.length ? scopes.some(({ ptype }) => pipeline.hasUi(ptype)) : pipeline.hasUi(type),
    rules: manifest.Manifest.inUse(m) ? manifest.Manifest.activeCount(m) : null, code, offer: code && isEmpty && !st.analysis_dismissed && !st.analysed_at,
    tasks: { todo: 0, doing: 0, review: 0, done: 0, ...count(all.map(({ status }) => status)) }
  }
}

const count = <T extends string>(all: readonly T[]): Partial<Record<T, number>> => {
  const counts: Partial<Record<T, number>> = {}
  for (const one of all) counts[one] = (counts[one] ?? 0) + 1
  return counts
}

/** What the workspace is: the user's choice, else what its manifest says, else its files. */
export function typeOf(st: PipelineState, m: manifest.Manifest, found: Detected): ProjectType {
  const presets = [m, ...m.projects].flatMap((scope) => scope.presets)
  const [first] = presets.length ? presets : [...found.root, ...found.projects.flatMap((project) => project.presets)]
  return st.project_type ?? (first ? ProjectType.fromPreset(first) : 'web_app')
}

function stepOf(store: Store, st: PipelineState, id: Step, type: ProjectType, projects: readonly ProjectScope[]): PlanStep {
  const { enabled: on, ran_at } = PipelineState.step(st, id)
  const root = path.dirname(store.root())
  const here = (output: Output | null): Output | null => output && { ...output, value: path.isAbsolute(output.value) ? path.relative(root, output.value).split(path.sep).join('/') : output.value }
  const scope = (project: ProjectScope | null, options: readonly pipeline.StepOption[], picks: readonly string[]): StepScope => ({
    project: project?.id ?? null, name: project?.name ?? '', type: project ? project.ptype : projects.length && id === 'architecture' ? null : type,
    options: options.map((option) => ({
      ...option, key: pipeline.optionKey(option.id), picked: picks.includes(option.id), output: here(project ? pipeline.projectOutput(store, project, option.id) : pipeline.optionOutput(store, option.id))
    }))
  })
  const isSplit = id === 'architecture' && projects.length > 0
  const workspace = isSplit
    ? scope(null, pipeline.workspaceOptions(type), PipelineState.workspacePicks(st, type, projects))
    : scope(null, pipeline.stepOptions(id, type), PipelineState.picks(st, id, type))
  const own = isSplit ? projects.map((project) => scope(project, pipeline.stepOptions(id, project.ptype), PipelineState.projectPicks(st, project))) : []
  return { id, on, ran_at, fresh: pipeline.stepFresh(store, st, id), scopes: [workspace, ...own] }
}
