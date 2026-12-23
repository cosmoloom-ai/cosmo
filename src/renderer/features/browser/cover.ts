/** What of the window lies over a place. A page of the browser is drawn by the system over everything here, so it has to make room. */

/** Boxes over the page: menus, labels and toasts (popovers), dialogs, and the terminal that floats with its button. */
const OVER = ':popover-open, dialog:modal, [data-floating], [data-testid="floating-button"]'
/** What stands at the foot of the window and stays for a while: the page goes on above it. */
const AT_THE_FOOT = '[data-at^="bottom"], [data-floating], [data-testid="floating-button"]'
/** With less than this left above, it is covered. */
const LEAST = 160
const AIR = 8

/** 0: nothing. A number: so much of its lower end. `all`: it lies under something. */
export function coverOf(place: DOMRect): number | 'all' {
  let cut = 0
  for (const box of document.querySelectorAll<HTMLElement>(OVER)) {
    const { left, right, top, bottom, width, height } = box.getBoundingClientRect()
    if (width === 0 || height === 0 || right <= place.left || left >= place.right || bottom <= place.top || top >= place.bottom) continue
    if (!box.matches(AT_THE_FOOT) || top - AIR - place.top < LEAST) return 'all'
    cut = Math.max(cut, Math.ceil(place.bottom - top + AIR))
  }
  return cut
}

/** Calls `changed` when a box over the page came, went or got another size. */
export function followCovers(changed: () => void): () => void {
  const sizes = new ResizeObserver(changed)
  const look = (): void => {
    sizes.disconnect()
    for (const box of document.querySelectorAll(OVER)) sizes.observe(box)
    changed()
  }
  // Both come to every element that opens or closes; only on their way down.
  document.addEventListener('beforetoggle', soon, true)
  document.addEventListener('toggle', look, true)
  const dialogs = new MutationObserver(look)
  dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'data-floating'] })
  look()
  /** A popover that is about to open has its place in the next moment. */
  function soon(): void {
    queueMicrotask(look)
  }
  return () => {
    document.removeEventListener('beforetoggle', soon, true)
    document.removeEventListener('toggle', look, true)
    dialogs.disconnect()
    sizes.disconnect()
  }
}
