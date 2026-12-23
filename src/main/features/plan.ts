import * as pipeline from '../../core/pipeline'
import { type Interview, PipelineState, type ProjectType, type Requirement, type Step } from '../../core/pipeline'
import { removeWhere } from '../../core/util/lists'
import type { PlanAgent, PlanAsk, PlanJob, PlanReview, PlanState, RequirementChange } from '../../shared/plan'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { PlanJobs } from '../plan/jobs'
import { approve, reviews, takeBack } from '../plan/reviews'
import { Folders, planState } from '../plan/state'
import { text } from '../text'

/** Paths a change of which can change what the plan shows. */
const OF_THE_PLAN = /^(\.cosmo|contracts|docs|diagrams|ux)(\/|$)/

/** The way from an idea to tasks: the intent, the requirements and the design steps, what agents do for it, and what waits for the user's look. */
export const planFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const jobs = new PlanJobs(storeOf, app.settings, app.prefs)
  const folders = new Folders()
  const bump = (root: string, ...files: string[]): void => app.workspaces.get(root).ws.events.bump('design', files)
  jobs.on('wrote', ({ root, error }) => {
    const open = app.workspaces.find(root)
    if (!open) return
    open.ws.events.bump('design')
    open.ws.events.bump('tasks')
    if (error) app.messages.tell({ title: text('plan.job_failed'), detail: error, tone: 'err', on: { root, page: { place: 'plan', view: 'overview' } } })
  })
  const follow = (root: string, changed: () => void): (() => void) =>
    app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => {
      if (domain === 'tasks' || (domain === 'design' && (!ids.length || ids.some((id) => OF_THE_PLAN.test(id))))) changed()
    })

  const changeRequirements = (root: string, change: (all: Requirement[]) => void): void => {
    pipeline.updateRequirements(storeOf(root), change)
    bump(root, '.cosmo/requirements.json')
  }
  const changeState = (root: string, change: (state: PipelineState) => void): void => {
    pipeline.updateState(storeOf(root), change)
    bump(root, '.cosmo/pipeline.json')
  }

  return {
    call: {
      /** Saves the intent over the text the window had; when the file holds another by now, that comes back instead. */
      saveIntent(root: string, intent: string, had: string): { changed: string } | null {
        const store = storeOf(root)
        const now = pipeline.intent(store)
        if (now !== had && now !== intent) return { changed: now }
        if (now !== intent) {
          pipeline.saveIntent(store, intent)
          bump(root, '.cosmo/intent.md')
        }
        return null
      },
      saveAnswers(root: string, answers: string[]): void {
        const store = storeOf(root)
        const interview: Interview = pipeline.interview(store)
        pipeline.saveInterview(store, { ...interview, questions: interview.questions.map((question, at) => ({ ...question, answer: (answers[at] ?? '').trim() })) })
        bump(root, '.cosmo/interview.json')
      },
      skipQuestions(root: string): void {
        pipeline.clearInterview(storeOf(root))
        bump(root, '.cosmo/interview.json')
      },

      /** Adds a requirement, or finds the one that says the same; its id. */
      addRequirement(root: string, words: string): string {
        const { id } = pipeline.addRequirement(storeOf(root), words)
        bump(root, '.cosmo/requirements.json')
        return id
      },
      editRequirement: (root: string, id: string, change: RequirementChange): void => changeRequirements(root, (all) => {
        const requirement = all.find((one) => one.id === id)
        if (requirement) Object.assign(requirement, change)
      }),
      /** Takes it away and returns it with its place, for Undo. */
      removeRequirement(root: string, id: string): { requirement: Requirement; at: number } | null {
        const at = pipeline.requirements(storeOf(root)).findIndex((one) => one.id === id)
        const requirement = pipeline.requirements(storeOf(root))[at]
        changeRequirements(root, (all) => void removeWhere(all, (one) => one.id === id))
        return requirement ? { requirement, at } : null
      },
      restoreRequirement: (root: string, requirement: Requirement, at: number): void => changeRequirements(root, (all) => {
        if (!all.some(({ id }) => id === requirement.id)) all.splice(at, 0, requirement)
      }),

      /** Takes an optional step into the plan or out of it; what it made stays. */
      setStep: (root: string, step: Step, on: boolean): void => changeState(root, (st) => void (PipelineState.stepMut(st, step).enabled = on)),
      /** What a step makes: for the workspace (null), or for one of its projects. */
      pick: (root: string, step: Step, project: string | null, picks: string[]): void => changeState(root, (st) => {
        if (project === null) PipelineState.stepMut(st, step).picks = picks
        else PipelineState.projectMut(st, project).picks = picks
      }),
      /** Another type of project recommends other things. */
      setType: (root: string, project: string | null, type: ProjectType): void => changeState(root, (st) => {
        if (project !== null) Object.assign(PipelineState.projectMut(st, project), { project_type: type, picks: null })
        else {
          st.project_type = type
          PipelineState.stepMut(st, 'architecture').picks = null
        }
      }),
      declineAnalysis: (root: string): void => changeState(root, (st) => void (st.analysis_dismissed = true)),

      /** Lets an agent do a part of it in the background; `live.jobs` tells how it goes. */
      ask: (root: string, ask: PlanAsk, who: PlanAgent): void => jobs.add(root, ask, who),
      dropJob: (root: string, id: string): void => jobs.drop(root, id),
      approve(root: string, id: string): void {
        approve(storeOf(root), id)
        bump(root)
      },
      takeBack(root: string, id: string): void {
        takeBack(storeOf(root), id)
        bump(root)
        app.workspaces.get(root).ws.events.bump('tasks')
      }
    },
    live: {
      state: snapshot<string, PlanState>((root) => planState(storeOf(root), folders), follow),
      jobs: snapshot<string, PlanJob[]>((root) => jobs.of(root), (root, changed) => jobs.on('change', (at) => at === root && changed())),
      reviews: snapshot<string, PlanReview[]>((root) => reviews(storeOf(root)), follow)
    }
  }
}
