import { homeFor, Provider } from '../accounts'
import { AppConfig } from '../config'
import * as liveRuns from '../config/live_runs'
import { Link, type SavedLink } from '../link/link'
import { placeOf } from '../remote'
import { readerWithSettings } from '../session'
import * as term from '../term'
import type { TermSession } from '../term'
import type { Permissions } from './permissions'
import { hooksFile, loadRuns } from './records'
import { Run } from './run'
import type { Sessions } from './sessions'
import { canOf, RunState } from './types'

/**
 * Bring back the workspace's saved sessions. One whose agent still runs in the background core (the window closed, the agent did not)
 * is followed from where it was left, as if the window had never closed. Any other that ran ended with the last Cosmo: it is
 * interrupted, and resumes when this installation started it. Returns the ones that still run, with when their records were written.
 */
export async function restore(sessions: Sessions, permissions: Permissions): Promise<Map<string, number>> {
  const { root, store } = sessions.ws
  const known = liveRuns.get(root)
  const saved = await loadRuns(store, known)
  const wereLive = saved.filter(({ record }) => RunState.isLive(record.state) && sessions.belongs(record.cwd))
  const kept = new Map((wereLive.length > 0 ? await term.keptSessions() : []).map((one) => [one.key, one]))
  const running = new Map<string, number>()
  for (const one of saved) {
    const run = Run.restore(one)
    // Only what this installation started goes on by itself.
    if (known.includes(run.id)) run.info.limit_reset = one.record.limit_reset
    sessions.add(run)
    sessions.claim(run, null)
    const listed = wereLive.includes(one) ? kept.get(run.id) : undefined
    const terminal = listed && !listed.wire ? term.attachKeptListed(listed) : null
    if (terminal) reattach(sessions, run, terminal)
    else if (listed?.wire) reconnect(sessions, run, listed, one.record.link)
    if (run.proc.alive) {
      running.set(run.id, one.written)
    } else if (run.live) {
      run.interrupted = known.includes(run.id)
      run.cut = RunState.isBusy(run.info.state)
      sessions.setState(run, 'stopped')
    }
    run.info.resumable = sessions.resumable(run)
    // Only what it does from now on is news.
    sessions.attention.observe(run.id, run.info.state)
  }
  permissions.expireGone()
  for (const id of running.keys()) permissions.restore(sessions.need(id))
  return running
}

/** Go on with a conversation where the Cosmo before this one left it. One that had not begun is begun again. */
function reconnect(sessions: Sessions, run: Run, listed: term.SessionInfo, saved: SavedLink | null): void {
  const wire = term.resumeWire(listed, saved?.seen ?? 0, saved?.sent ?? [])
  if (!wire) return
  const link = saved && new Link(saved.protocol, wire, saved)
  if (!link?.isOpen) return wire.forget()
  const { info, proc } = run
  proc.link = link
  proc.opens_turn = false
  proc.model = info.model
  info.connected = true
  info.can = canOf(info.agent, link.protocol)
  sessions.ready(run)
  sessions.touch(run)
}

function reattach(sessions: Sessions, run: Run, terminal: TermSession): void {
  const { info, proc } = run
  const provider = Provider.of(info.agent)
  terminal.setAgent(info.agent)
  proc.term = terminal
  proc.hooked = run.abilities.hooks
  proc.record_here = placeOf(info.cwd) === null
  proc.opens_turn = false
  proc.model = info.model
  proc.reader = readerWithSettings(AppConfig.provider(sessions.config, info.agent), {
    cwd: info.cwd,
    started: info.started,
    session: info.session,
    source: run.source[0],
    offset: run.source[1],
    hooks: hooksFile(sessions.ws.store, run.id),
    hooks_read: run.hooks_read,
    claimed: sessions.claimed,
    home: provider && run.account !== null ? homeFor(provider, run.account) : null
  })
  run.hooks_read = null
  sessions.ready(run)
  sessions.touch(run)
}
