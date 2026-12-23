import type { AgentKind } from '../core/providers'
import type { Device, Screen } from '../core/screens'

export type { Device, Screen } from '../core/screens'

/** The scheme the screens are shown under: every project has an origin of its own, and none is the app's. */
export const SCREEN_SCHEME = 'cosmo-screen'

/** A screen as the window shows it. */
export interface ScreenInfo extends Screen {
  /** The states its page can show besides the usual one. */
  states: string[]
  /** The picture's path from the project on; null while there is none. */
  thumb: string | null
}

export interface ScreensState {
  /** The last changed first; other designs of a screen among them. */
  screens: ScreenInfo[]
  /** The address of the page that shows them live. */
  page: string
  /** What that page is given (`cosmo.update`), without colours and selection. */
  canvas: Record<string, unknown>
  devices: { id: Device; w: number; h: number }[]
  /** What a new screen is for when nothing else is chosen. */
  usual: Device
  /** Those of the platforms in the manifest; none when it names none. */
  fixed: Device[]
  /** The screens whose last change by an agent can be taken back. */
  changed: string[]
}

/** What an agent is asked to design in the background. */
export type ScreenAsk =
  /** A new screen, one for each device. */
  | { do: 'new'; request: string; devices: Device[] }
  | { do: 'change'; name: string; request: string; notes: string[] }
  /** Another design to compare it with. */
  | { do: 'variant'; name: string; request: string }

export interface ScreenJob {
  id: string
  does: ScreenAsk['do']
  /** The screen it is about; of a new one null until it is there. */
  screen: string | null
  /** What was asked. */
  text: string
  device: Device
  agent: AgentKind
  state: 'queued' | 'working' | 'failed'
  /** Unix seconds. */
  since: number
  error: string | null
}

/** What the user wants an agent to know about a place in a screen. */
export interface ScreenNote {
  id: string
  /** In the page, in its own points; null: about the whole screen. */
  at: { x: number; y: number } | null
  /** The element there, in words. */
  on: string
  text: string
  /** Unix seconds: when an agent got it. */
  sent: number | null
}

/** A key pressed while the keyboard is in a screen, for the shortcuts of the window. */
export type ScreenKey = Record<'key' | 'code', string> & Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat', boolean>
