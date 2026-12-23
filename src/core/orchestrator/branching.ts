import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { homeFor } from '../accounts'
import * as checkpoints from '../checkpoints'
import type { Restored } from '../checkpoints'
import { lookup, reasonText, t, tf } from '../i18n'
import { newUuid, type ChatEntry } from '../session'
import { carriedMessage, carryText, claudePromptParent, copyClaudeThrough, recordUuid, rekey } from '../session/fork'
import { inside, reason } from '../util/paths'
import { fill } from '../../shared/fill'
import type { Launcher } from './launch'
import type { Mail } from './mail'
import { carryFile } from './records'
import type { Run } from './run'
import type { Sessions } from './sessions'
import type { Snapshots } from './snapshots'
import { isUsers, turnsOf } from './turns'
import { RunSpec } from './types'

/** What a fork of an agent that cannot fork itself carries of the conversation. */
const CARRIED_CHARS = 60_000

/** What "Rewind to here" can do for a message. */
export interface RewindCheck {
  /** There is a snapshot of the files from before it. */
  files: boolean
}

/**
 * Where a fork of `entries` ends (exclusive): after the turn of the entry `seq`, up to the user's next message, or by default after the
 * last finished turn (the running one is left out).
 */
export function forkEnd(entries: readonly ChatEntry[], seq: number | null, working: boolean): number {
  if (seq === null) return working ? entries.findLastIndex((e) => isUsers(e.item)) : entries.length
  const next = entries.findIndex((e) => e.seq > seq && isUsers(e.item))
  return next < 0 ? entries.length : next
}

/** Forks, side chats, and going back to an earlier message. */
export class Branching {
  /** Rewinds under way: another click gets the same one. */
  private readonly rewinding = new Map<string, Promise<string>>()

  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher,
    private readonly mail: Mail,
    private readonly snapshots: Snapshots
  ) {}

  /** There is something to fork: the agent said something. */
  canFork(run: Run): boolean {
    return hasReply(run.chat.entries())
  }

  /**
   * A new session beside this one with the conversation through the turn of chat entry `seq` (null: the last finished turn), in the
   * same folder with the same settings. `question` is asked in it at once (a side chat). This session stays as it is.
   */
  async fork(run: Run, seq: number | null, question: string | null): Promise<Run> {
    const { info, chat } = run
    const entries = chat.entries()
    const end = forkEnd(entries, seq, info.state === 'working' || info.state === 'waiting')
    const kept = entries.slice(0, end)
    if (!hasReply(kept)) throw new Error(t('fork.empty'))
    const asked = question?.trim() || null
    const spec: RunSpec = {
      ...RunSpec.default(),
      title: tf(asked === null ? 'fork.title' : 'fork.side_title', { title: info.title }),
      seat: { ...run.spec.seat, role: 'lead' },
      cwd: info.cwd,
      is_leader: true,
      plain: true
    }
    const last = run.abilities.transcript ? kept.findLast((e) => e.key !== null && recordUuid(e.key) !== null) : undefined
    const transcript = last && this.transcript(run)
    const copy = chat.forked(end, transcript ? (key) => key : () => null)
    let say: number | null = null
    const introduce = (): void => {
      copy.push({ type: 'status', text: tf('fork.from', { title: info.title }) })
      if (asked !== null) say = copy.push({ type: 'user_message', text: asked })
    }

    if (last && transcript) {
      // Claude goes on with a copy of its transcript through the last record of that turn.
      const session = newUuid()
      const made = await copyClaudeThrough(transcript, recordUuid(last.key!)!, session)
      const { size } = await fsp.stat(made.path)
      copy.rekey((key) => rekey(key, made.renamed))
      introduce()
      return this.launcher.start(
        spec,
        (fork) => {
          fork.info.session = session
          fork.source = [made.path, size]
          fork.account = run.account
          fork.shown_in = say
          fork.next = { kind: 'resume', session, text: asked ?? '' }
        },
        copy
      )
    }
    introduce()
    return this.launcher.start(
      spec,
      (fork) => {
        const { store } = this.sessions.ws
        const file = carryFile(store, fork.id)
        fs.writeFileSync(file, carryText(info.title, turnsOf(kept), CARRIED_CHARS))
        fork.account = run.account
        fork.shown_in = say
        fork.carries = asked === null
        fork.next = { kind: 'restart', text: asked === null ? '' : carriedMessage(file, asked) }
      },
      copy
    )
  }

  /** Whether the session can go back to before its prompt `seq`; throws why it cannot. */
  async rewindCheck(run: Run, seq: number): Promise<RewindCheck> {
    this.promptAt(run, seq)
    await this.snapshots.settled(run)
    return { files: await checkpoints.exists(run.info.cwd, checkpoints.refName(run.id, seq)) }
  }

  /**
   * Go back to before prompt `seq`: Claude resumes a copy of its transcript cut there, idle. With `files` the files of the session's
   * folder go back, too; the chat says how that went. Returns the prompt's text, for the composer.
   */
  rewind(run: Run, seq: number, files: boolean): Promise<string> {
    const known = this.rewinding.get(run.id)
    if (known) return known
    const job = this.rewindNow(run, seq, files).finally(() => {
      this.rewinding.delete(run.id)
      run.changing = false
    })
    this.rewinding.set(run.id, job)
    return job
  }

  private async rewindNow(run: Run, seq: number, files: boolean): Promise<string> {
    const { sessions } = this
    const { uuid, text } = this.promptAt(run, seq)
    if (files) {
      if (!(await this.rewindCheck(run, seq)).files) throw new Error(t('rewind.no_snapshot'))
      this.checkAlone(run)
    }
    const transcript = this.transcript(run)
    const before = transcript === null ? null : await claudePromptParent(transcript, uuid)
    if (transcript === null || before === null) throw new Error(t('rewind.not_recorded'))
    const session = newUuid()
    const copy = before.parent === null ? null : await copyClaudeThrough(transcript, before.parent, session)
    const size = copy === null ? 0 : (await fsp.stat(copy.path)).size

    // The user may have sent something meanwhile, or another session may have started in the folder.
    this.promptAt(run, seq)
    if (files) this.checkAlone(run)
    run.changing = true
    run.user_stopped = false
    const { chat, info, proc } = run
    proc.kill()
    proc.detach()
    const [followed] = run.source
    info.session = copy === null ? null : session
    run.source = copy === null ? [null, 0] : [copy.path, size]
    sessions.claim(run, followed)
    chat.truncate(chat.entries().findIndex((e) => e.seq === seq))
    chat.rekey((key) => (copy === null ? null : rekey(key, copy.renamed)))
    sessions.note(run, t('rewind.done'))
    sessions.setState(run, 'stopped')
    sessions.updateResumable(run)
    if (files) await this.restoreFiles(run, seq)

    run.changing = false
    if (!sessions.runs.has(run.id) || run.user_stopped) return text
    // The agent comes back idle on what is left of the conversation, unless the user stopped it while the files went back.
    if (copy !== null) this.launcher.relaunch(run, { kind: 'resume', session, text: '' })
    else if (run.spec.plain) this.launcher.relaunch(run, { kind: 'restart', text: '' })
    else if (chat.queued().length > 0) this.mail.goOn(run)
    return text
  }

  private async restoreFiles(run: Run, seq: number): Promise<void> {
    try {
      const done = await new checkpoints.Restore(run.info.cwd, run.id, seq).run()
      this.sessions.say(run, { type: done.failed.length === 0 ? 'status' : 'error', text: restoreNote(done) })
    } catch (e) {
      this.sessions.say(run, { type: 'error', text: tf('rewind.files_failed', { error: reasonText(reason(e)) }) })
    }
  }

  /** The prompt `seq` with its record; throws why the session cannot go back to it now. */
  private promptAt(run: Run, seq: number): { uuid: string; text: string } {
    const { chat } = run
    if (!run.abilities.transcript) throw new Error(t('rewind.unsupported'))
    if (run.busy || run.changing || chat.hasPendingPermission() || chat.pendingAsks().length > 0) throw new Error(t('rewind.busy'))
    const entry = chat.entries().find((e) => e.seq === seq)
    if (!entry) throw new Error(t('session.message_gone'))
    const uuid = entry.key === null ? null : recordUuid(entry.key)
    if (entry.item.type !== 'user_message' || uuid === null) throw new Error(t('rewind.not_recorded'))
    return { uuid, text: entry.item.text }
  }

  /** Throws the titles of the other open sessions in the folder whose files would go back, or around it: they would lose their changes. */
  private checkAlone(run: Run): void {
    const { cwd } = run.info
    const others = [...this.sessions.live()].filter((one) => one !== run && (inside(one.info.cwd, cwd) || inside(cwd, one.info.cwd)))
    if (others.length > 0) throw new checkpoints.InUse(others.map((one) => one.info.title))
  }

  private transcript(run: Run): string | null {
    return run.transcript(homeFor('claude', run.account))
  }
}

const hasReply = (entries: readonly ChatEntry[]): boolean => entries.some((e) => e.item.type === 'agent_text')

/** How many files went back, which could not, and where the ones from just before are kept. */
function restoreNote({ changed, failed, undo }: Restored): string {
  const app = (key: string, values: Record<string, string>): string => fill(lookup('app', key) ?? key, values)
  const done = failed.length === 0 ? tf('rewind.files_done', { n: changed }) : app('chat.rewind_files_partial', { error: failed.join('; ') })
  return undo === null ? done : `${done} ${app('chat.rewind_files_undo', { ref: undo })}`
}
