import type { KeySpec } from './keys'
import type { RawNode } from './tree'

export type System = 'windows' | 'macos' | 'linux'

/** A top-level window of an app. */
export interface Window {
  id: number
  pid: number
  title: string
  /** The app's program; on macOS its bundle, on Linux its name. */
  path: string
  /** On the screen: in pixels, on macOS in points. */
  left: number
  top: number
  right: number
  bottom: number
  minimized: boolean
}

/** One thing to do with an element. `open`: expand or, when open, collapse; `default`: an old control's own action. */
export type Act = 'invoke' | 'toggle' | 'select' | 'expand' | 'collapse' | 'open' | 'show' | 'write' | 'append' | 'number' | 'default'

/** What computer use needs of a system. Elements are meant by their place in the last `read`. */
export interface Desktop {
  readonly system: System
  /** What the user has to allow first, and whether they did. */
  permissions(): Promise<Permissions>
  /** Front to back. */
  windows(): Promise<Window[]>
  /** The elements of a window, at most `max`, each before its children. */
  read(window: number, max: number): Promise<RawNode[]>
  /** False: the element cannot do it. */
  act(at: number, what: Act, text?: string): Promise<boolean>
  scroll(at: number, across: number, down: number, pages: number): Promise<void>
  foreground(): Promise<number>
  raise(window: number): Promise<void>
  /** False: the system did not take it. */
  press(key: KeySpec): Promise<boolean>
  type(text: string): Promise<boolean>
  /** `elsewhere`: another program's window is at that point. */
  click(window: number, x: number, y: number): Promise<'ok' | 'blocked' | 'elsewhere'>
  /** Save a picture; returns its size. */
  capture(window: Window, file: string): Promise<[width: number, height: number]>
  /** Ends the program that acts, whatever it is doing. */
  stop(): void
}

type Granted = 'granted' | 'missing' | 'not_required'

export interface Permissions {
  accessibility: Granted
  screenRecording: Granted
  /** Which are missing, and what the user can do. */
  missing: string[]
  message?: string
}
