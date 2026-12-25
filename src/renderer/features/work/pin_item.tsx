import { MenuItem } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { currentPrefs, setPrefs, usePrefs } from '../../lib/prefs'
import { useWork } from './work'

/** Keeps a session in one of the lists of the sidebar, or takes it out. */
export function setKept(list: 'pinned_runs' | 'folded', id: string, on: boolean): void {
  const all = currentPrefs().sidebar[list]
  const others = all.filter((one) => one !== id)
  if (on || others.length < all.length) void setPrefs({ sidebar: { [list]: on ? [...others, id] : others } })
}

/** Keeps a session at the top of the sidebar, whatever it does. One that works for another is under that one. */
export function PinItem({ id }: { id: string }) {
  const isPinned = usePrefs((prefs) => prefs.sidebar.pinned_runs.includes(id))
  if (!useWork()?.some((one) => one.id === id)) return null
  return <MenuItem icon={isPinned ? 'pin-off' : 'pin'} onClick={() => setKept('pinned_runs', id, !isPinned)}>{t(isPinned ? 'side.unpin' : 'side.pin')}</MenuItem>
}
