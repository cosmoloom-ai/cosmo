import { AgentKind } from '../providers'

export { Book, file, HISTORY_LIMIT, load, update } from './book'
export { Draft } from './draft'
export * as extraArgs from './extra_args'
export * as precheck from './precheck'
export * as schedule from './schedule'
export {
  Automation, DEFAULT_GRACE_MINUTES, PrecheckResult, Run, RunStatus, type Due, type Precheck, type Trigger, type WorkspaceMode
} from './types'

/*
 * Scheduled automations live in one file of the user's own config folder, so a repository can never bring an automation or
 * a precheck command with it. The app runs them (`scheduler.ts`); `cosmo automation` edits the same file under its lock.
 */

/** An agent by its id, its name or its public id (`claude`, `Claude Code`), however it is spelled. */
export function agentNamed(name: string): AgentKind | null {
  const squash = (s: string): string => s.replace(/[-_ ]/g, '').toLowerCase()
  const wanted = squash(name)
  if (!wanted) return null
  return AgentKind.all().find((kind) => [kind, AgentKind.label(kind), AgentKind.spec(kind).catalog_id].some((id) => squash(id) === wanted)) ?? null
}
