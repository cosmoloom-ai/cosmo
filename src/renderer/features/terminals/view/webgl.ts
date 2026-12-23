import { WebglAddon } from '@xterm/addon-webgl'
import type { Terminal } from '@xterm/xterm'

/** Browsers keep about 16 of these for a page and take the oldest away; the diagrams need some, too. */
const MOST = 12
let used = 0

/** Draws a terminal on the graphics card while there is room for it; else, and when the card gives up, the browser draws it. */
export function drawFast(terminal: Terminal): () => void {
  if (used >= MOST) return () => {}
  const addon = new WebglAddon()
  let there = true
  used++
  const stop = (): void => {
    if (!there) return
    there = false
    used--
    addon.dispose()
  }
  addon.onContextLoss(stop)
  try {
    terminal.loadAddon(addon)
  } catch {
    // No WebGL here: the browser draws.
    stop()
  }
  return stop
}
