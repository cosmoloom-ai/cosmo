import { powerSaveBlocker } from 'electron'
import { Level } from '../core/attention'
import { Awake } from '../core/awake'
import type { PrefsFile } from './prefs_file'
import type { Sessions } from './sessions'

/** Keeps the computer from sleeping as the user chose: always, while an agent works, or never. */
export function keepAwake(prefs: PrefsFile, sessions: Sessions): void {
  const awake = new Awake(powerSaveBlocker)
  const update = (): void => {
    const { keep_awake } = prefs.get()
    awake.update(keep_awake, keep_awake === 'agent' && sessions.all().some(({ orchestrator }) => orchestrator.runs().some((run) => Level.of(run) === 'working')))
  }
  prefs.on('change', update)
  sessions.on('change', update)
  update()
}
