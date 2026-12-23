/**
 * The design flow. The manifest comes first (the platform and the rules), then two steps that are always there: the intent (what the user
 * wants, written after a short interview) and the requirements; tasks are made from them. Everything else is optional and runs only when the
 * user adds it: architecture and diagrams, database, API contracts, screens, documents. Each part remembers what it was made from, so the
 * Plan can offer to update it.
 */

export { analysisPrompt, applyAnalysis, hasCode, offerAnalysis } from './pipeline/analysis'
export { type Fresh, designContext, markRan, platformSection, requirementsFresh, stepFresh, tasksFresh } from './pipeline/context'
export { Interview, type Question, clearInterview, intent, intentPrompt, interview, interviewPrompt, parseQuestions, saveIntent, saveInterview } from './pipeline/intent'
export { type Job, type JobKind, type Output, diagramKey, optionOutput, projectJobs, projectOutput, stepJobs } from './pipeline/jobs'
export { type ProjectScope, projectScopes, projectType, scopesFrom } from './pipeline/projects'
export { cleanText } from './pipeline/reply'
export { Priority, ReqKind, Requirement, addRequirement, applyRequirements, requirements, requirementsPrompt, uncovered, updateRequirements } from './pipeline/requirements'
export { type Ran, runJob } from './pipeline/run'
export { PipelineState, ProjectPlan, type StepState, digest, state, updateState } from './pipeline/state'
export { type Need, ProjectType, Step, type StepOption, hasUi, optionDesc, optionKey, optionLabel, stepOptions, workspaceOptions } from './pipeline/steps'
export { type TaskMerge, applyTasks, tasksPrompt } from './pipeline/tasks'
