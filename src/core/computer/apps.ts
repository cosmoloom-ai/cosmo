import { MethodError } from '../control_messages'
import type { Desktop, Window } from './desktop'

/** Which app and window a command means. */

/** The program without its folder, `.exe` and `.app`, as agents name apps. */
export const appName = (path: string): string => path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1).replace(/\.(exe|app)$/i, '')

/** Whether `selector` names this app: `pid:N`, or its program with or without `.exe`, `.app` or folder, in any case. */
export function appMatches(selector: string, pid: number, path: string): boolean {
  const wanted = selector.trim().toLowerCase()
  if (wanted.startsWith('pid:')) return wanted.slice(4).trim() === String(pid)
  if (!wanted || !path) return false
  return wanted === path.toLowerCase() || wanted.replace(/\.(exe|app)$/, '') === appName(path).toLowerCase()
}

/** The windows of the app that `selector` names, front to back; the title of a window names it too. */
export function windowsOf(selector: string, all: readonly Window[]): Window[] {
  const ofApp = all.filter((w) => appMatches(selector, w.pid, w.path))
  const found = ofApp.length ? ofApp : all.filter((w) => w.title.toLowerCase() === selector.trim().toLowerCase())
  if (!found.length) throw new MethodError('app_not_found', `no running app \`${selector}\` with a window (see list-apps)`)
  const apps = new Set(found.map((w) => w.pid)).size
  if (apps > 1) throw new MethodError('ambiguous_app', `\`${selector}\` matches ${apps} running apps; use --app pid:<number> (see list-apps)`)
  return found
}

/** A window, and its place among those of its app. */
export type Target = [window: Window, index: number]

export async function findWindow(desktop: Desktop, p: { app: string | null; window_id: number | null; window_index: number | null }): Promise<Target> {
  if (!p.app) throw new MethodError('invalid_argument', '--app is required')
  const windows = windowsOf(p.app, await desktop.windows())
  const index = p.window_id === null ? (p.window_index ?? 0) : windows.findIndex((w) => w.id === p.window_id)
  const window = windows[index]
  if (window) return [window, index]
  const why = p.window_id === null ? `\`${p.app}\` has ${windows.length} windows` : `no window ${p.window_id} for \`${p.app}\` (see list-windows)`
  throw new MethodError('window_not_found', why)
}

export const describeApp = (w: Window): object => ({ name: appName(w.path), bundleId: w.path, pid: w.pid })

export const describeWindow = (w: Window, index: number): object => ({
  id: w.id,
  index,
  title: w.title,
  x: w.left,
  y: w.top,
  width: w.right - w.left,
  height: w.bottom - w.top,
  isMinimized: w.minimized
})
