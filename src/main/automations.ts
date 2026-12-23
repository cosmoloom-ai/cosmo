import { powerMonitor } from 'electron'
import type { Automation, Run } from '../core/automations'
import { Scheduler } from '../core/automations/scheduler'
import type { Notices } from './notices'
import type { Sessions } from './sessions'
import { text } from './text'
import type { Workspaces } from './workspaces'

/** Runs that were to start by themselves and did not: the user is told, for nobody was looking. */
const LOST = new Set(['failed', 'unavailable', 'missed'])

/** Runs the automations of the open workspaces, with or without the window in front, and after the computer slept. */
export function runAutomations(workspaces: Workspaces, sessions: Sessions, notices: Notices): Scheduler {
  const scheduler = new Scheduler({
    roots: () => workspaces.all().map(({ root }) => root),
    sessions: (root) => sessions.all().find((one) => one.root === root)?.orchestrator ?? null
  })
  const check = (): void => scheduler.check()
  // A session that only writes changes no run.
  const states = new Map<string, string>()
  sessions.on('run', ({ root, id }) => {
    const state = sessions.run(root, id)?.state
    const key = `${root} ${id}`
    if (states.get(key) === state) return
    if (state) states.set(key, state)
    else states.delete(key)
    check()
  })
  workspaces.on('change', check)
  powerMonitor.on('resume', check)

  scheduler.on('started', ({ automation, run }) => notices.say({ title: automation.name, text: text('automations.started'), agent: automation.agent, root: automation.workspace, run_id: run.session }))
  scheduler.on('problem', (problem) => notices.say({ title: text('hub.automations'), text: problem, kind: 'failed' }))
  let told: Set<string> | null = null
  scheduler.on('change', () => {
    const lost = scheduler.book.runs.filter((run) => run.trigger === 'scheduled' && LOST.has(run.status)).map((run) => [nameOf(run), run] as const)
    // What happened before Cosmo started is in the history.
    if (told) for (const [name, run] of lost) if (!told.has(name)) tellLost(run, scheduler.book.get(run.automation_id))
    told = new Set(lost.map(([name]) => name))
  })
  const tellLost = (run: Run, automation: Automation | null): void => {
    const mine = automation && workspaces.all().some(({ root }) => root === automation.workspace)
    if (mine) notices.say({ title: automation.name, text: run.error ?? text(`automations.status.${run.status}`), kind: 'failed', agent: automation.agent, root: automation.workspace }, 'done')
  }
  return scheduler
}

const nameOf = (run: Run): string => `${run.id} ${run.occurrences}`
