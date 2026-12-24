import type { Page } from './page'

/** A page that is in a window of its own: a task, a file (`code`), a diagram, Home, all terminals of a workspace or (`shell`) one of them. */
export interface PopOut {
  root: string
  page: Page
  /** Its window stays over those of other apps. */
  on_top: boolean
}

/** What is known of a page by its place and what it shows; null: a page that has no window of its own. */
export function popKey(root: string, page: Page): string | null {
  switch (page.place) {
    case 'home': return `home ${root}`
    case 'task': return `task ${page.run} ${root}`
    case 'code': return page.file ? `file ${page.file} ${root}` : null
    case 'terminals': return page.shell ? `terminal ${page.shell} ${root}` : `terminals ${root}`
    case 'design': return page.view === 'diagrams' && page.item ? `diagram ${page.item} ${root}` : null
    case 'git':
    case 'browser': return null
    // Saved by a version that had other pages.
    default: return null
  }
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** So much of a window has to be on a screen: its head, to take hold of it. */
const [HOLD_WIDTH, HOLD_HEIGHT] = [120, 40]

/** Where a window goes that was at `at` when another screen may have been connected: there, or in the middle of the first screen. */
export function onScreens(at: Rect, screens: readonly Rect[]): Rect {
  const isHeld = screens.some((screen) => {
    const wide = Math.min(at.x + at.width, screen.x + screen.width) - Math.max(at.x, screen.x)
    return wide >= HOLD_WIDTH && at.y >= screen.y && at.y + HOLD_HEIGHT <= screen.y + screen.height
  })
  const [first] = screens
  if (isHeld || !first) return at
  const [width, height] = [Math.min(at.width, first.width), Math.min(at.height, first.height)]
  return { x: Math.round(first.x + (first.width - width) / 2), y: Math.round(first.y + (first.height - height) / 2), width, height }
}
