import { useSyncExternalStore } from 'react'
import { DEFAULT_PREFS, patchPrefs, type Prefs, type PrefsPatch } from '../../shared/prefs'
import { api, follow, live } from './ipc'
import { reuse } from './reuse'

let saved: Prefs = DEFAULT_PREFS
/** Changes made here that the main process has not confirmed: they show at once. */
let ahead: PrefsPatch[] = []
let shown: Prefs = DEFAULT_PREFS
const listeners = new Set<() => void>()

function update(): void {
  shown = reuse(shown, ahead.reduce(patchPrefs, saved))
  for (const listener of listeners) listener()
}

/** Starts following the preferences; settles when they are there. */
export function loadPrefs(): Promise<void> {
  return new Promise((done) => {
    follow(live.app.prefs, 'all', (next) => {
      if (!('set' in next)) return
      saved = next.set
      update()
      done()
    })
  })
}

export const currentPrefs = (): Prefs => shown
export function onPrefs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A part of the preferences; the component draws again only when that part changes. */
export const usePrefs = <T>(pick: (prefs: Prefs) => T): T => useSyncExternalStore(onPrefs, () => pick(shown))

export async function setPrefs(patch: PrefsPatch): Promise<void> {
  ahead = [...ahead, patch]
  update()
  try {
    saved = await api.app.setPrefs(patch)
  } finally {
    ahead = ahead.filter((other) => other !== patch)
    update()
  }
}
