import { InboxItem } from '../inbox'
import { Envelope } from '../bus'
import * as tasks from '../tasks'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Run } from './run'
import type { Sessions } from './sessions'

/**
 * A run says how it went: to the session that started it while that one lives, else to the user's Inbox. A step of a mission says it to
 * the mission, which asks the user only when it needs them.
 */
export function report(sessions: Sessions, run: Run, body: string, ok: boolean): void {
  const { info } = run
  const parent = sessions.get(info.parent)
  if (parent?.live) {
    sessions.deliver(parent, { ...Envelope.new_('done', info.role, body), from_run: run.id, failed: !ok })
  } else if (!info.mission) {
    sessions.toInbox(run, InboxItem.new_(ok ? 'report' : 'error', run.label, info.title, body))
    sessions.fire('inbox_new', { run_id: run.id })
  }
  info.reported = true
  sessions.touch(run)
}

/** The task of a top-level run that is done goes to Review, once. */
export function closeTask(sessions: Sessions, run: Run): void {
  const { task_id, parent } = run.info
  if (run.task_closed || parent !== null || task_id === null) return
  run.task_closed = true
  try {
    tasks.setStatus(sessions.ws.store, task_id, 'review')
    sessions.ws.events.bump('tasks', [task_id])
  } catch (e) {
    logWarn(`task ${task_id}: ${reason(e)}`)
  }
  sessions.fire('task_done', { task_id, run_id: run.id })
}
