import * as checkpoints from '../checkpoints'
import { limiter } from '../util/async'
import type { Run } from './run'

/** Repositories read at once. */
const AT_ONCE = 4

/** Keeps the files of a Claude session as they are before each prompt, so that rewinding to it can also bring them back. */
export class Snapshots {
  private readonly limit = limiter(AT_ONCE)
  private readonly taking = new Map<string, Promise<unknown>>()

  /** Called whenever the chat changed or the run started: a prompt that is new gets its snapshot. */
  take(run: Run): void {
    const { info, id } = run
    // Before it has its place in the queue its folder is not known.
    if (!run.abilities.transcript || !run.live || info.state === 'queued') return
    const prompt = run.chat.entries().findLast(({ item }) => item.type === 'user_message')
    if (!prompt || (run.checkpointed !== null && prompt.seq <= run.checkpointed)) return
    run.checkpointed = prompt.seq
    const { cwd } = info
    // Outside a git repository there is none.
    const job = this.limit(() => checkpoints.capture(cwd, checkpoints.refName(id, prompt.seq))).catch(() => {})
    this.taking.set(id, job)
    void job.then(() => this.taking.get(id) === job && this.taking.delete(id))
  }

  /** The one being taken is there. */
  async settled(run: Run): Promise<void> {
    await this.taking.get(run.id)
  }

  /** Delete the snapshots of a run that is removed. */
  async forget(run: Run): Promise<void> {
    if (run.checkpointed === null) return
    await this.settled(run)
    await checkpoints.forget(run.info.cwd, run.id)
  }
}
