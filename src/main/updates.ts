import { reasonText } from '../core/i18n'
import { type Notice, Updater } from '../core/update'
import { VERSION } from '../core/version'
import type { UpdatePrefs } from '../shared/prefs'
import type { Messages } from './messages'
import type { PrefsFile } from './prefs_file'
import { text } from './text'

/** The app's own updates, as the preferences say. What the user has to know of them is told as a message. */
export function createUpdater(prefs: PrefsFile, messages: Messages): Updater {
  const updater = new Updater({ prefs: () => prefs.get().updates, skipDelay: (version) => void prefs.set({ updates: { skip_delay_for: version } }) })
  const chosen = ({ mode, channel, delay_days }: UpdatePrefs): string => `${mode} ${channel} ${delay_days}`
  let before = chosen(prefs.get().updates)
  prefs.on('change', () => {
    const now = chosen(prefs.get().updates)
    if (now === before) return
    before = now
    updater.prefsChanged()
  })
  updater.on('notice', (notice) => messages.tell({ title: words(notice), tone: 'error' in notice ? 'err' : notice.kind === 'up_to_date' ? 'ok' : 'info' }))
  return updater
}

function words(notice: Notice): string {
  switch (notice.kind) {
    case 'up_to_date':
      return text('update.up_to_date')
    case 'available':
      return text('update.available_toast', { version: notice.version })
    case 'ready':
      return text('update.ready_toast', { version: notice.version })
    case 'check_failed':
      return text('update.check_failed', { error: reasonText(notice.error) })
    case 'download_failed':
      return text('update.download_failed', { error: reasonText(notice.error) })
    case 'apply_failed':
      return text('update.apply_failed', { version: notice.version, error: reasonText(notice.error) || text('update.apply_failed_unknown'), current: VERSION })
  }
}
