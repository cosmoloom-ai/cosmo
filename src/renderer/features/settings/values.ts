import type { PrefsPatch } from '../../../shared/prefs'
import type { AppSettings } from '../../../shared/settings'
import { attempt } from '../../kit/toasts'
import { api, live, useLive } from '../../lib/ipc'
import { setPrefs } from '../../lib/prefs'

/** The app's settings; `undefined` until they are there. */
export const useAppSettings = (): AppSettings | undefined => useLive(live.settings.app, 'all')
export const setApp = (change: Partial<AppSettings>): void => void attempt(() => api.settings.set(change))
/** Changes preferences, and says so when that fails. */
export const setPref = (patch: PrefsPatch): void => void attempt(() => setPrefs(patch))
