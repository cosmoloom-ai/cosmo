import fs from 'node:fs'
import path from 'node:path'
import { AppConfig, type ProviderSettings } from '../../core/config'
import * as manifest from '../../core/manifest'
import { newId } from '../../core/model'
import * as pipeline from '../../core/pipeline'
import { type Job, type Output, PipelineState, type ProjectType, type Step } from '../../core/pipeline'
import * as screens from '../../core/screens'
import type { Store } from '../../core/store'
import * as tasks from '../../core/tasks'
import { Emitter } from '../../core/util/emitter'
import type { PlanAgent, PlanAsk, PlanJob, PlanPart } from '../../shared/plan'
import type { PrefsFile } from '../prefs_file'
import type { Settings } from '../settings'
import { text, why } from '../text'
import { before } from './reviews'

interface Entry extends PlanJob {
  root: string
  ask: PlanAsk
  settings: ProviderSettings
}

const PARTS: Record<PlanAsk['do'], PlanPart | null> = { questions: 'intent', intent: 'intent', requirements: 'requirements', tasks: 'tasks', step: null, analyse: 'intent' }
const now = (): number => Math.floor(Date.now() / 1000)

/** What agents do for the plans: one thing at a time in each workspace, for each part builds on the one before. */
export class PlanJobs extends Emitter<{ change: string; wrote: { root: string; error: string | null } }> {
  private entries: Entry[] = []
  private readonly busy = new Set<string>()

  constructor(private readonly storeOf: (root: string) => Store, private readonly settings: Settings, private readonly prefs: PrefsFile) {
    super()
  }

  of(root: string): PlanJob[] {
    return this.entries.filter((entry) => entry.root === root).map(({ id, part, does, agent, state, since, items, error }) => ({ id, part, does, agent, state, since, items, error }))
  }

  add(root: string, ask: PlanAsk, who: PlanAgent): void {
    const config = this.settings.get()
    const settings = who ? AppConfig.provider(config, who.agent) : AppConfig.oneshotReady(config)
    if (who && who.model !== 'default') settings.default_model = who.model
    const part = ask.do === 'step' ? ask.step : PARTS[ask.do]!
    this.check(root, ask)
    // One that failed makes room for the next try.
    this.entries = this.entries.filter((entry) => entry.root !== root || entry.part !== part || entry.state !== 'failed')
    if (this.entries.some((entry) => entry.root === root && entry.part === part)) return
    this.entries.push({ id: newId('plan'), root, ask, settings, part, does: ask.do, agent: settings.kind, state: 'queued', since: now(), items: [], error: null })
    this.emit('change', root)
    void this.work(root)
  }

  /** What is missing is said before an agent is asked. */
  private check(root: string, ask: PlanAsk): void {
    const store = this.storeOf(root)
    const needs = ask.do === 'intent' ? pipeline.interview(store).idea : ask.do === 'questions' || ask.do === 'requirements' ? pipeline.intent(store) : 'nothing'
    if (!needs.trim()) throw new Error(text('flow.intent_empty'))
    if (ask.do === 'tasks' && !pipeline.requirements(store).length) throw new Error(text('plan.needs_requirements'))
  }

  /** Takes a job off the list; the answer of one that runs is not used. */
  drop(root: string, id: string): void {
    this.entries = this.entries.filter((entry) => entry.root !== root || entry.id !== id)
    this.emit('change', root)
  }

  private async work(root: string): Promise<void> {
    if (this.busy.has(root)) return
    this.busy.add(root)
    for (;;) {
      const next = this.entries.find((entry) => entry.root === root && entry.state === 'queued')
      if (!next) break
      next.state = 'working'
      next.since = now()
      this.emit('change', root)
      try {
        await this.run(next)
        this.entries = this.entries.filter((entry) => entry !== next)
      } catch (error) {
        next.state = 'failed'
        next.error = why(error)
      }
      this.emit('change', root)
      this.emit('wrote', { root, error: next.error })
    }
    this.busy.delete(root)
  }

  private async run(entry: Entry): Promise<void> {
    const { root, ask, settings } = entry
    const store = this.storeOf(root)
    const answer = async (prompt: string): Promise<string | null> => {
      const { complete } = await import('../../core/providers')
      const reply = await complete(settings, 'default', prompt, root)
      return this.entries.includes(entry) ? reply : null
    }
    const platform = pipeline.platformSection(store)
    switch (ask.do) {
      case 'questions': {
        const idea = pipeline.intent(store)
        const reply = await answer(pipeline.interviewPrompt(idea, platform))
        if (reply) pipeline.saveInterview(store, { idea, questions: pipeline.parseQuestions(reply) })
        return
      }
      case 'intent': {
        const reply = await answer(pipeline.intentPrompt(pipeline.interview(store), platform))
        if (!reply) return
        const intent = pipeline.cleanText(reply)
        if (!intent.trim()) throw new Error(text('plan.empty_reply'))
        const keep = before(store, ['.cosmo/intent.md'])
        pipeline.saveIntent(store, intent)
        pipeline.clearInterview(store)
        return keep({ part: 'intent', agent: settings.kind, made: [], warnings: [] })
      }
      case 'requirements': {
        const intent = pipeline.intent(store)
        const m = manifest.load(store)
        const rules = manifest.Manifest.inUse(m) ? manifest.Manifest.toMarkdown(m) : ''
        const reply = await answer(pipeline.requirementsPrompt(intent, platform, rules, pipeline.requirements(store)))
        if (!reply) return
        const keep = before(store, ['.cosmo/requirements.json'])
        pipeline.applyRequirements(store, reply)
        return keep({ part: 'requirements', agent: settings.kind, made: [], warnings: [] })
      }
      case 'tasks': {
        const prompt = pipeline.tasksPrompt(pipeline.intent(store), platform, pipeline.requirements(store), tasks.load(store), designNote(store))
        const reply = await answer(prompt)
        if (!reply) return
        const keep = before(store, [])
        pipeline.applyTasks(store, reply, this.prefs.get().new_worktree)
        return keep({ part: 'tasks', agent: settings.kind, made: [], warnings: [] })
      }
      case 'step': {
        const jobs = jobsOf(store, ask, await pipeline.projectType(store, root), await pipeline.projectScopes(store, root))
        if (!jobs.length) throw new Error(text('plan.nothing_picked'))
        return this.make(entry, jobs, [ask.step])
      }
      case 'analyse':
        return this.analyse(entry, ask, answer)
    }
  }

  private async analyse(entry: Entry, ask: Extract<PlanAsk, { do: 'analyse' }>, answer: (prompt: string) => Promise<string | null>): Promise<void> {
    const { root, settings } = entry
    const store = this.storeOf(root)
    const reply = await answer(pipeline.analysisPrompt())
    if (!reply) return
    const [intent, requirements] = [before(store, ['.cosmo/intent.md']), before(store, ['.cosmo/requirements.json'])]
    pipeline.applyAnalysis(store, reply)
    intent({ part: 'intent', agent: settings.kind, made: [], warnings: [] })
    requirements({ part: 'requirements', agent: settings.kind, made: [], warnings: [] })
    const scopes = await pipeline.projectScopes(store, root)
    const type = await pipeline.projectType(store, root)
    const drawn = ask.diagrams.filter(({ picks }) => picks.length > 0)
    // What was picked are the steps' picks from now on.
    pipeline.updateState(store, (st) => {
      for (const { project, picks } of drawn) {
        if (project === null) PipelineState.stepMut(st, 'architecture').picks = picks
        else PipelineState.projectMut(st, project).picks = picks
      }
      if (drawn.length) {
        PipelineState.stepMut(st, 'architecture').enabled = true
        st.project_type ??= type
      }
      if (ask.ui.length) Object.assign(PipelineState.stepMut(st, 'ui_design'), { enabled: true, picks: ask.ui })
    })
    this.emit('wrote', { root, error: null })
    const jobs = drawn.flatMap(({ project, picks }) => jobsOf(store, { do: 'step', step: 'architecture', project, from_code: true }, type, scopes, picks))
    if (jobs.length) await this.make(entry, jobs, ['architecture'])
    if (ask.ui.length) await this.make(entry, pipeline.stepJobs('ui_design', ask.ui, true), ['ui_design'])
  }

  /** Makes one thing after the other. A job may bring others: a plan of screens becomes one for each. */
  private async make(entry: Entry, jobs: readonly Job[], steps: readonly Step[]): Promise<void> {
    const { root, settings } = entry
    const store = this.storeOf(root)
    const queue = jobs.map((job) => ({ job, item: { title: job.title, state: 'queued' as PlanJob['items'][number]['state'], error: null as string | null } }))
    const show = (): void => {
      entry.items = queue.map(({ item }) => ({ ...item }))
      this.emit('change', root)
    }
    const keep = before(store, jobs.flatMap(({ kind }) => (kind.kind === 'file' ? [kind.path] : kind.kind === 'diagram' ? [pipeline.diagramKey(kind.name)] : [])))
    const made: { title: string; output: Output | null; is_new: boolean }[] = []
    const warnings: string[] = []
    for (let at = 0; at < queue.length; at++) {
      const { job, item } = queue[at]!
      if (!this.entries.includes(entry)) break
      item.state = 'working'
      show()
      const had = outputOf(store, root, job)
      try {
        const ran = await pipeline.runJob(store, root, settings, job)
        item.state = 'done'
        warnings.push(...ran.warnings)
        if (job.kind.kind !== 'screen_plan') made.push({ title: job.title, output: outputOf(store, root, job), is_new: had === null })
        queue.splice(at + 1, 0, ...ran.more.map((more) => ({ job: more, item: { title: more.title, state: 'queued' as const, error: null } })))
      } catch (error) {
        item.state = 'failed'
        item.error = why(error)
      }
      show()
      this.emit('wrote', { root, error: null })
    }
    for (const step of made.length ? steps : []) {
      pipeline.markRan(store, step)
      keep({ part: step, agent: settings.kind, made, warnings })
    }
    const failed = queue.filter(({ item }) => item.state === 'failed').map(({ item }) => `${item.title}: ${item.error}`)
    if (failed.length) throw new Error(failed.join('\n'))
  }
}

/** Where a job's work is, once it is there. */
function outputOf(store: Store, root: string, { kind }: Job): Output | null {
  if (kind.kind === 'screen') {
    const screen = screens.list(store).find(({ title, name }) => title === kind.title || name === screens.nameFor(kind.title))
    return screen ? { kind: 'file', value: `screen:${screen.name}` } : null
  }
  if (kind.kind === 'screen_plan') return null
  const made: Output = kind.kind === 'diagram' ? { kind: 'diagram', value: pipeline.diagramKey(kind.name) } : { kind: 'file', value: kind.path }
  return fs.existsSync(path.join(root, made.value)) ? made : null
}

/** The jobs of a step: for the workspace, or for one of its projects. */
function jobsOf(store: Store, ask: Extract<PlanAsk, { do: 'step' }>, type: ProjectType, scopes: readonly pipeline.ProjectScope[], wanted: readonly string[] | null = null): Job[] {
  const st = pipeline.state(store)
  const project = scopes.find(({ id }) => id === ask.project)
  if (ask.project !== null) return project ? pipeline.projectJobs(project, wanted ?? PipelineState.projectPicks(st, project), ask.from_code) : []
  const picks = wanted ?? (ask.step === 'architecture' ? PipelineState.workspacePicks(st, type, scopes) : PipelineState.picks(st, ask.step, type))
  return pipeline.stepJobs(ask.step, picks, ask.from_code)
}

/** What of the design the planner of tasks is told: the diagrams, contracts and documents there are, and the screens. */
function designNote(store: Store): string {
  const made = pipeline.Step.all().filter((step) => step !== 'ui_design').flatMap((step) =>
    pipeline.stepOptions(step, 'web_app').flatMap(({ id }) => {
      const output = pipeline.optionOutput(store, id)
      return output ? [`- ${pipeline.optionLabel(id)}: \`${output.value}\`\n`] : []
    }))
  const list = made.length ? `\n## Design documents\nRead those that matter for a task, and name them in its detail:\n${[...new Set(made)].join('')}` : ''
  return `${list}${screens.tasksNote(store)}`
}
