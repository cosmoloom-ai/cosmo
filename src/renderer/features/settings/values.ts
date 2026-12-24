import { useSyncExternalStore } from 'react'
import type { PrefsPatch } from '../../../shared/prefs'
import type { AppSettings } from '../../../shared/settings'
import { attempt } from '../../kit/toasts'
import { api, follow, live } from '../../lib/ipc'
import { setPrefs } from '../../lib/prefs'
import { reuse } from '../../lib/reuse'

let saved: AppSettings | undefined
/** Changes made here that the app has not confirmed: they show at once, and one that comes right after them starts from them. */
let ahead: Partial<AppSettings>[] = []
let shown: AppSettings | undefined
let isFollowing = false
const listeners = new Set<() => void>()

function update(): void {
  if (saved) shown = reuse(shown, Object.assign({}, saved, ...ahead) as AppSettings)
  for (const listener of listeners) listener()
}
function listen(listener: () => void): () => void {
  listeners.add(listener)
  if (!isFollowing) {
    isFollowing = true
    follow(live.settings.app, 'all', (next) => {
      if (!('set' in next)) return
      saved = next.set
      update()
    })
  }
  return () => void listeners.delete(listener)
}

/** The app's settings; `undefined` until they are there. */
export const useAppSettings = (): AppSettings | undefined => useSyncExternalStore(listen, () => shown)
/** The settings now, for a change of a part of one: what was drawn may be older. */
export const currentApp = (): AppSettings | undefined => shown
export const setApp = (change: Partial<AppSettings>): void => void attempt(async () => {
  ahead = [...ahead, change]
  update()
  try {
    saved = await api.settings.set(change)
  } finally {
    ahead = ahead.filter((other) => other !== change)
    update()
  }
})
/** Changes preferences, and says so when that fails. */
export const setPref = (patch: PrefsPatch): void => void attempt(() => setPrefs(patch))
