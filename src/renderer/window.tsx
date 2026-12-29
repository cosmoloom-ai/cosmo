import { createRoot } from 'react-dom/client'
import type { LiveRef } from '../shared/ipc'
import './base.css'
import { Alone } from './app/alone'
import { App } from './app/app'
import { ComputerSign } from './features/computer/computer_sign'
import { shareDrafts } from './features/pop_outs/pop_outs'
import { Boundary } from './kit/boundary'
import { installRipples } from './kit/ripple'
import { installTooltips } from './kit/tooltip'
import { ALONE, IS_SIGN } from './lib/alone'
import { setAddedNames } from './lib/agent_names'
import { whenFree } from './kit/dialog'
import { FROM_OUTSIDE, installShortcuts, runCommand, setKeyOverrides } from './lib/commands'
import { type Locale, setLocale } from './lib/i18n'
import { api, follow, live } from './lib/ipc'
import { currentPrefs, loadPrefs, onPrefs } from './lib/prefs'
import { setTheme } from './lib/theme'

document.documentElement.dataset.platform = window.cosmo.platform
// A click on a button leaves the keyboard where it was (the message being written, the terminal); Tab still reaches buttons.
document.addEventListener('mousedown', (event) => {
  if ((event.target as Element).closest('button') && !(event.target as Element).closest('input, textarea, [contenteditable]')) event.preventDefault()
})

function applyLook(): void {
  const { look, animations, window_blur } = currentPrefs()
  // `system` is what the main process says: the user's choice of light or dark is set there, for the whole app.
  setTheme({ mode: 'system', look, motion: animations })
  document.documentElement.toggleAttribute('data-blur', window_blur)
}

/** Follows a live value from the start on; settles when the first one has been used. */
const following = <T,>(ref: LiveRef<'all', T>, use: (value: T) => unknown): Promise<void> => new Promise((done) => {
  follow(ref, 'all', async (update) => {
    if ('set' in update) await use(update.set)
    done()
  })
})

async function start(): Promise<void> {
  await Promise.all([loadPrefs(), following(live.app.locale, (locale) => setLocale(locale as Locale)), following(live.app.keys, setKeyOverrides), following(live.agents.added, setAddedNames)])
  applyLook()
  onPrefs(applyLook)
  installShortcuts()
  installTooltips()
  installRipples()
  shareDrafts()
  // From the menu bar, which serves whichever window is in front.
  window.cosmo.onCommand(({ id, payload }) => {
    const run = (): void => void (runCommand(id, payload) || (ALONE && api.popOuts.runInMain(id)))
    if (FROM_OUTSIDE.has(id)) whenFree(run)
    else run()
  })
  createRoot(document.getElementById('root')!).render(IS_SIGN ? <ComputerSign /> : <Boundary part="window">{ALONE ? <Alone {...ALONE} /> : <App />}</Boundary>)
}
void start()
