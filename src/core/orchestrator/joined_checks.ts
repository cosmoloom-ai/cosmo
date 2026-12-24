import * as bus from '../bus'
import { type CheckResult, mostTelling, namedTests, runCheck } from '../checks'
import { isTrusted } from '../config/workspace_trust'
import { currentBranch, headCommit } from '../git'
import { knowledge, type Ran } from '../knowledge'
import * as projectEnv from '../project_env'
import * as remote from '../remote'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Run } from './run'
import type { Sessions } from './sessions'

/** Characters of what went wrong in one check. */
const FAILURE_CHARS = 5000
/** One nobody ran for so long is perhaps not how the project is checked any more. */
const RECENT_MS = 30 * 24 * 3600 * 1000

/**
 * When the parts of a divided task are all in one folder, Cosmo runs the project's tests there itself, and the lead gets what they say with
 * the answers. So it need not spend a turn on running them, nor read all that they print.
 */
export class JoinedChecks {
  constructor(private readonly sessions: Sessions) {}

  /** Whether they are run for the parts of `run`, which are all done. `changed`: the ones that changed files. */
  wanted(run: Run, changed: readonly Run[]): boolean {
    const { config, ws } = this.sessions
    const { cwd, permission } = run.info
    return config.run_checks && permission !== 'plan' && changed.length > 0 && changed.every(({ info }) => info.cwd === cwd) && remote.placeOf(cwd) === null && isTrusted(ws.root)
  }

  /** What the lead is told; null: there is nothing to run, or it was given up. */
  async run(run: Run, signal: AbortSignal): Promise<bus.Envelope | null> {
    const { cwd } = run.info
    const { root } = this.sessions.ws
    try {
      const commands = await this.commandsFor(run)
      if (commands.length === 0 || signal.aborted) return null
      run.checking = commands
      this.sessions.wake(run)
      const env = await projectEnv.resolve(root)
      const results: CheckResult[] = []
      // One after another: two that start at once are slower than each alone.
      for (const command of commands) results.push(await runCheck(command, cwd, { env: Object.fromEntries(env), most: FAILURE_CHARS, signal }))
      if (signal.aborted) return null
      void this.keep(cwd, results).catch((e: unknown) => logWarn(`noting the checks in ${cwd}: ${reason(e)}`))
      return bus.Envelope.new_('done', 'Cosmo', `Checked with all parts in place:\n${results.map(told).join('\n')}`)
    } catch (e) {
      logWarn(`checks in ${cwd}: ${reason(e)}`)
      return null
    } finally {
      run.checking = []
    }
  }

  /**
   * What an agent ran here before. The tests that only the project itself names are run where the agent could run them without asking as well.
   */
  private async commandsFor({ info }: Run): Promise<string[]> {
    const known = (await knowledge.checks(info.cwd, this.sessions.ws.root)).filter(({ at }) => Date.now() - at < RECENT_MS)
    const named = info.permission === 'full' ? await namedTests(info.cwd) : null
    return mostTelling([...known, ...(named ? [named] : [])]).map(({ command }) => command)
  }

  private async keep(cwd: string, results: readonly CheckResult[]): Promise<void> {
    const ran = results.flatMap(({ ms: _, ok, ...rest }): Ran[] => (ok === 'unknown' ? [] : [{ ...rest, ok, whole: true, failures: rest.failures.slice(0, FAILURE_CHARS / 3) }]))
    const [commit, branch] = await Promise.all([headCommit(cwd), currentBranch(cwd)])
    if (ran.length > 0) await knowledge.checked(cwd, this.sessions.ws.root, ran, { files: [], commit, branch, session: null })
  }
}

function told({ command, ok, counts, failures, ms }: CheckResult): string {
  const how = ok === 'unknown' ? 'gave no result' : ok ? 'passed' : 'failed'
  const more = [counts, `${(ms / 1000).toFixed(1)} s`].filter(Boolean).join(', ')
  return `\`${command}\` ${how} (${more})${failures ? `:\n${failures}` : ''}`
}
