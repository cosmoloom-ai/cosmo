import { t, tf } from '../i18n'
import { AgentKind } from '../providers'
import { sleep } from '../util/async'
import type { Mail } from './mail'
import type { Permissions } from './permissions'
import { closeTask, report } from './reports'
import type { Router } from './router'
import type { AgentProcess, Run } from './run'
import { exitMessage } from './screen_text'
import type { Sessions } from './sessions'
import { lastReport } from './turns'
import { RunState } from './types'
import type { Ways } from './ways'

/** The last output of a program that ended is on the screen once it is quiet for so long. */
const LAST_OUTPUT_MS = 100
const LAST_OUTPUT_AT_LATEST_MS = 1000
/** How long its last records are waited for. */
const LAST_RECORDS_MS = 1000
/** Lines of the log a run that did not report itself is reported with. */
const REPORT_LINES = 25

/** What happens when an agent's program ended, or never started. */
export class Exits {
  constructor(
    private readonly sessions: Sessions,
    private readonly permissions: Permissions,
    private readonly router: Router,
    private readonly mail: Mail,
    private readonly ways: Ways
  ) {}

  /** The program of `proc` ended. */
  async ended(run: Run, proc: AgentProcess): Promise<void> {
    const program = proc.program!
    if (proc.over) return
    proc.over = true
    if (run.proc === proc && run.live) {
      const drawing = (): boolean => (proc.term?.quietFor() ?? Infinity) < LAST_OUTPUT_MS
      for (let waited = 0; waited < LAST_OUTPUT_AT_LATEST_MS && drawing(); waited += LAST_OUTPUT_MS) await sleep(LAST_OUTPUT_MS)
      await Promise.race([proc.reader?.finish(), sleep(LAST_RECORDS_MS)])
    }
    proc.detach()
    program.forget()
    proc.ended.resolve()
    if (this.sessions.closed || run.proc !== proc || !run.live) return
    if (program.lost()) this.lost(run)
    else if (proc.link && !proc.ready) this.ways.fallBack(run, exitMessage(linesOf(proc)) ?? t('chat.exited'), false)
    else this.finished(run, program.tryWait() === true)
  }

  /** The agent of `run` could not be started; the log says why. */
  failed(run: Run, proc: AgentProcess): void {
    proc.over = true
    proc.detach()
    proc.ended.resolve()
    if (!this.sessions.closed) this.finished(run, false)
  }

  /** The background core died and took the agent along. It did not fail: like at a restart it is interrupted, and can be resumed. */
  private lost(run: Run): void {
    run.cut = RunState.isBusy(run.info.state)
    this.close(run)
    run.interrupted = true
    this.sessions.note(run, t('chat.core_lost'))
    this.sessions.setState(run, 'stopped')
  }

  private finished(run: Run, ok: boolean): void {
    const { sessions } = this
    const { proc, info, chat } = run
    // `cosmo done` right before the end is its report.
    this.router.drain()
    const screen = linesOf(proc)
    if (screen.length > 0) sessions.appendLog(run, screen.join('\n'))
    const log = [...run.log, ...screen]
    this.close(run)
    const gaveUp = lastReport(chat.entries())?.ok === false
    if (!ok) {
      const said = exitMessage(log)
      sessions.say(run, { type: 'error', text: said ? `${tf('chat.exited_saying', { agent: AgentKind.label(info.agent) })}\n${said}` : t('chat.exited') })
    } else if (!gaveUp && chat.entries().at(-1)?.item.type !== 'done') {
      sessions.say(run, { type: 'done', summary: '', ok: true })
    }
    sessions.setState(run, ok ? 'done' : 'failed')

    if (!info.reported) {
      const tail = log.slice(-REPORT_LINES).join('\n')
      report(sessions, run, ok ? tail : `The run failed.\n\n${tail}`, ok)
    }
    if (ok && !gaveUp) closeTask(sessions, run)
    sessions.fire(ok ? 'run_finished' : 'run_failed', { run_id: run.id, role: info.role })
    // A message sent just as a working agent ended goes on with it. One that never got past its start-up keeps its messages: the
    // user may have declined its start-up prompt.
    if (proc.ready && chat.queued().length > 0 && !chat.queuePaused()) this.mail.goOn(run)
    else sessions.announceEnd(run, ok ? 'done' : 'failed')
  }

  private close(run: Run): void {
    this.permissions.expire(run)
    run.chat.finishRunningTools()
    run.chat.giveUpDelivery()
    Object.assign(run.info, { starting: false, screen_prompt: false, waiting_for: [] })
    this.sessions.updateResumable(run)
  }
}

/** What the program showed last, or said beside the conversation. */
const linesOf = ({ term, link }: AgentProcess): readonly string[] => term?.lines() ?? link?.said.split(/\r?\n/).filter((line) => line.trim()) ?? []
