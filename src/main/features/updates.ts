import { app as electron } from 'electron'
import { reasonText } from '../../core/i18n'
import { currentNotes, notesSeen, unseenNotes } from '../../core/update'
import { VERSION } from '../../core/version'
import type { UpdateState } from '../../shared/settings'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { openOutside } from '../windows'

const told = (phase: UpdateState['phase']): UpdateState['phase'] => (phase.kind === 'failed' ? { ...phase, error: reasonText(phase.error) } : phase)

/** New versions of Cosmo itself. */
export const updatesFeature = ({ updater }: App) => ({
  call: {
    check: (): Promise<void> => updater.check(true),
    download: (): Promise<void> => updater.download(),
    /** Offers the version that the user's delay holds back. */
    skipDelay: (): Promise<void> => updater.skipDelay(),
    /** Quits, puts the new version in and starts it. */
    async restart(): Promise<void> {
      if (await updater.wantRestart()) electron.quit()
    },
    /** The user was told what this version brought. */
    notesSeen: (): void => notesSeen(),
    openPage: (): void => openOutside(updater.page())
  },
  live: {
    state: snapshot<'all', UpdateState>(
      () => ({ version: VERSION, phase: told(updater.phase), offered: updater.offer?.version ?? null, ready: updater.ready?.version ?? null, notes: currentNotes(), is_new: unseenNotes() !== null }),
      (_key, changed) => updater.on('change', changed)
    )
  }
})
