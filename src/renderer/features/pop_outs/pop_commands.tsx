import type { Page } from '../../../shared/page'
import { popKey } from '../../../shared/pop_outs'
import { useCommand } from '../../lib/commands'
import { currentPage, goTo, openOverlay, type OverlayKind, type Overlays, usePage } from '../../lib/nav'
import { codeOf, openFile } from '../code/code_state'
import { popOut } from './pop_outs'

/** The page on screen, or the file that is open on it. */
function onScreen(root: string): Page {
  const page = currentPage()
  if (page.place !== 'code') return page
  const { tabs, active } = codeOf(root)
  return { place: 'code', file: tabs.find(({ id }) => id === active)?.path }
}

/** In the main window: opens pages in windows of their own, and does what those windows leave to it. */
export function PopCommands({ root }: { root: string | null }) {
  const page = usePage()
  const isOpen = root !== null
  useCommand('page.popOut', () => {
    const shown = onScreen(root!)
    return popKey(root!, shown) === null ? false : void popOut(root!, shown)
  }, isOpen && (page.place === 'code' || popKey(root, page) !== null))
  useCommand('tabs.popOut', () => void popOut(root!, { place: 'terminals', shell: null }), isOpen)
  useCommand('agents.popOut', () => void popOut(root!, { place: 'home', view: 'now' }), isOpen)
  useCommand('page.show', (asked) => {
    const { root: at, page: next } = asked as { root: string; page: Page }
    goTo(next, at)
  })
  useCommand('overlay.show', (asked) => {
    const { kind, options } = asked as { kind: OverlayKind; options: Overlays[OverlayKind] }
    openOverlay(kind, options)
  })
  // Its window was closed: a file has its tab again. The user stays where they are.
  useCommand('page.back', (asked) => {
    const { root: at, page: back } = asked as { root: string; page: Page }
    if (back.place === 'code' && back.file) openFile(at, back.file, { keep: true })
  })
  return null
}
