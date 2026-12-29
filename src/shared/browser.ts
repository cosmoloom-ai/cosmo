/** The browser of a task: one for each worktree. */
export interface BrowserKey {
  root: string
  /** The worktree, or the project's folder itself. */
  cwd: string
}

export type Device = 'full' | 'tablet' | 'phone'
/** The screens a page can be looked at on, in points. */
export const DEVICES = { tablet: { width: 820, height: 1180, scale: 2 }, phone: { width: 390, height: 844, scale: 3 } } as const
/** What the page hears about light and dark; `system`: what the app itself has. */
export type PageScheme = 'system' | 'light' | 'dark'
/** The zooms of a page, in percent. */
export const ZOOMS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300] as const

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Every page of a browser on screen is awake. */
export const MOST_TABS = 12

export interface TabInfo {
  id: string
  url: string
  title: string
  /** The page's icon as a `data:` address. */
  icon: string | null
  loading: boolean
}

/** Why a page is not there. */
export interface Failure {
  kind: 'refused' | 'offline' | 'name' | 'certificate' | 'crashed' | 'blocked' | 'other'
  url: string
  /** The browser's own word for it (`ERR_CONNECTION_REFUSED`). */
  code: string
}

/** What a page wants, answered by the user alone. One is asked at a time. */
export type Ask = { id: string } & (
  | { kind: 'permission'; permission: string; site: string }
  | { kind: 'app'; app: string; url: string }
  | { kind: 'download'; name: string; bytes: number; site: string }
  | { kind: 'dialog'; dialog: 'alert' | 'confirm' | 'prompt'; text: string; value: string; site: string }
  /** An agent wants to use a site that is not of this computer. */
  | { kind: 'site'; site: string; url: string; agent: string }
)

/** The agent that uses the browser now. */
export interface Acting {
  session: string
  /** The agent's id (`claude`), and its name. */
  agent: string
  name: string
  did: Deed | null
  /** The user has taken the browser over: the agent's commands are refused. */
  paused: boolean
}
export type DeedKind = 'open' | 'look' | 'click' | 'type' | 'press' | 'scroll' | 'wait' | 'picture' | 'log' | 'run'
export interface Deed {
  kind: DeedKind
  /** What it was done to: a button's name, a key, an address. */
  what: string
}

/** An element of a page as an agent needs it to find it in the source. */
export interface MarkedElement {
  selector: string
  /** Its opening tag, shortened. */
  tag: string
  text: string
  /** In the page's own points, from the corner of what is visible. */
  rect: Rect
  styles: Record<string, string>
  /** The components it is in, the nearest last. */
  components: string[]
  /** Its place in the source, relative to the worktree. */
  source: { file: string; line: number | null } | null
}

/** An element the user pointed at, and what should change. */
export interface Mark {
  id: string
  /** Empty while it is being written. */
  note: string
  url: string
  /** The size of the page then: `phone, 390 × 844`. */
  size: { device: Device; width: number; height: number }
  element: MarkedElement
  /** The file with the picture. */
  picture: string | null
}

export interface Found {
  query: string
  total: number
  current: number
}

export interface BrowserState {
  tabs: TabInfo[]
  active: string | null
  /** The address of the tab on screen; empty: nothing is open. */
  url: string
  loading: boolean
  canBack: boolean
  canForward: boolean
  failure: Failure | null
  device: Device
  scheme: PageScheme
  /** In percent. */
  zoom: number
  /** Errors in the page's console and requests that failed, since it was opened. */
  errors: number
  warnings: number
  pointing: boolean
  marks: Mark[]
  /** The mark whose note is being written. */
  writing: string | null
  find: Found | null
  ask: Ask | null
  acting: Acting | null
  /** The window that has its page on screen, if one does. */
  window: number | null
}

/** A line of the console, or a request that failed. */
export interface LogEntry {
  id: number
  level: 'error' | 'warning' | 'info' | 'request'
  text: string
  /** `src/cart.ts:12`, or the address of the request. */
  source: string
  /** How often it came, one after the other. */
  count: number
  at: number
}

/** Where a task's page may be: what its programs serve now, and how to start one. */
export interface Starts {
  servers: FoundServer[]
  /** Commands of the project that start one. */
  commands: string[]
  /** A page in the worktree that needs no server. */
  file: { name: string; url: string } | null
}
export interface FoundServer {
  url: string
  port: number
  /** The program that listens. */
  process: string
  title: string
  /** It answers with a page, not only with data. */
  page: boolean
}

/** What goes into the session's message box: a line for the user, and the text for its agent. */
export interface MarksCard {
  title: string
  detail: string
  picture: string | null
  text: string
}

export interface Fit {
  /** Where the page is in its place. */
  view: Rect
  /** The page's own size in points, and how many of the screen one of them is. */
  width: number
  height: number
  scale: number
}

/** How a page lies in its place: over all of it, or as a phone or tablet in the middle, smaller when there is no room. `zoom` in percent. */
export function fit(place: { width: number; height: number }, device: Device, zoom: number): Fit {
  const z = zoom / 100
  if (device === 'full') return { view: { x: 0, y: 0, width: place.width, height: place.height }, width: Math.round(place.width / z), height: Math.round(place.height / z), scale: z }
  const screen = DEVICES[device]
  const room = { width: Math.max(80, place.width - 2 * EDGE), height: Math.max(80, place.height - 2 * EDGE) }
  const small = Math.min(1, room.width / screen.width, room.height / screen.height)
  const [width, height] = [Math.round(screen.width * small), Math.round(screen.height * small)]
  return { view: { x: Math.round((place.width - width) / 2), y: Math.round((place.height - height) / 2), width, height }, width: Math.round(screen.width / z), height: Math.round(screen.height / z), scale: small * z }
}
/** Room around a phone or tablet. */
const EDGE = 16
