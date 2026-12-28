import { shell, systemPreferences } from 'electron'
import { accessPage } from '../core/computer/mac'
import type { ComputerState } from '../shared/computer'
import type { MicrophoneAccess } from '../shared/voice'

/** What the system lets an app do only when its user allowed it, and where they do that. */
export type SystemAccess = 'microphone' | 'accessibility' | 'screen'

const MAC_PAGES: Record<SystemAccess, string> = { microphone: 'Privacy_Microphone', accessibility: 'Privacy_Accessibility', screen: 'Privacy_ScreenCapture' }

/** Asks for the microphone the first time; afterwards the answer that was given then. */
export async function microphoneAccess(): Promise<MicrophoneAccess> {
  if (process.platform === 'linux') return 'granted'
  const now = systemPreferences.getMediaAccessStatus('microphone')
  if (now === 'not-determined' && process.platform === 'darwin') return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied'
  return now === 'denied' || now === 'restricted' ? 'denied' : 'granted'
}

/** What macOS lets Cosmo do with other apps, without asking the user; null on other systems. */
export const computerAccess = (): ComputerState['access'] =>
  process.platform === 'darwin' ? { accessibility: systemPreferences.isTrustedAccessibilityClient(false), screen: systemPreferences.getMediaAccessStatus('screen') === 'granted', page: accessPage() } : null

/** Opens the page of the system's settings where this is allowed. */
export async function openAccessSettings(what: SystemAccess): Promise<void> {
  if (process.platform === 'darwin') await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${MAC_PAGES[what]}`)
  else if (process.platform === 'win32' && what === 'microphone') await shell.openExternal('ms-settings:privacy-microphone')
}
