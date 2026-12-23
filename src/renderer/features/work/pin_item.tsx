import { MenuItem } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { currentPrefs, setPrefs, usePrefs } from '../../lib/prefs'
import { useWork } from './work'

export function setPinned(id: string, on: boolean): void {
  const others = currentPrefs().sidebar.pinned_runs.filter((one) => one !== id)
  if (on || others.length < currentPrefs().sidebar.pinned_runs.length) void setPrefs({ sidebar: { pinned_runs: on ? [...others, id] : others } })
}

/** Keeps a session or a mission at the top of the sidebar, whatever it does. What a crew's leader started is under its leader. */
export function PinItem({ id }: { id: string }) {
  const isPinned = usePrefs((prefs) => prefs.sidebar.pinned_runs.includes(id))
  if (!useWork()?.some((one) => one.id === id)) return null
  return <MenuItem icon={isPinned ? 'pin-off' : 'pin'} onClick={() => setPinned(id, !isPinned)}>{t(isPinned ? 'side.unpin' : 'side.pin')}</MenuItem>
}
