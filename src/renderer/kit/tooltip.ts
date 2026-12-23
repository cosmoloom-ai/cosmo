import { leave } from './leave'
import styles from './tooltip.module.css'

const DELAY_MS = 450
const GAP = 6
const EDGE = 8

/**
 * One hover label for the whole window: any element with `data-tip` has one. With `data-tip-when="cut"` it shows
 * only while the element's own text does not fit.
 */
export function installTooltips(): void {
  const tip = document.createElement('div')
  tip.className = styles.tip ?? ''
  tip.popover = 'manual'
  tip.role = 'tooltip'
  document.body.append(tip)
  let owner: HTMLElement | null = null
  /** Pressed since the pointer came: it says nothing more until the pointer has left it. */
  let pressed: HTMLElement | null = null
  let timer = 0
  let x = 0
  let y = 0

  /** Something that came meanwhile lies over the element, or a menu is open beside it. */
  const covered = (element: HTMLElement): boolean => {
    // Not every popover: this label and the toasts are `manual`, and nothing waits under them.
    const menu = document.querySelector('[popover=auto]:popover-open')
    return !element.contains(document.elementFromPoint(x, y)) || (menu !== null && !menu.contains(element))
  }

  const hide = (): void => {
    window.clearTimeout(timer)
    owner = null
    if (!tip.matches(':popover-open')) return
    leave(tip)
    tip.hidePopover()
  }
  const show = (): void => {
    const text = owner?.dataset.tip
    if (!owner?.isConnected || !text || covered(owner)) return
    if (owner.dataset.tipWhen === 'cut' && owner.scrollWidth <= owner.clientWidth) return
    tip.textContent = text
    tip.showPopover()
    const at = owner.getBoundingClientRect()
    const { width, height } = tip.getBoundingClientRect()
    const left = Math.min(Math.max(EDGE, at.left + at.width / 2 - width / 2), innerWidth - width - EDGE)
    const below = at.bottom + GAP
    // Under the bar of the browser is a page, which lies over everything of the window.
    const fits = below + height + EDGE <= innerHeight && !owner.closest('[data-tips="above"]')
    tip.style.left = `${left}px`
    tip.style.top = `${fits ? below : at.top - height - GAP}px`
  }

  document.addEventListener('pointerover', (event) => {
    x = event.clientX
    y = event.clientY
    const next = (event.target as Element).closest<HTMLElement>('[data-tip]')
    if (next !== pressed) pressed = null
    if (next === owner) return
    hide()
    if (!next || next === pressed || event.buttons) return
    owner = next
    timer = window.setTimeout(show, DELAY_MS)
  })
  document.addEventListener('pointerdown', (event) => {
    pressed = (event.target as Element).closest<HTMLElement>('[data-tip]')
  }, true)
  for (const event of ['pointerdown', 'keydown', 'wheel', 'blur'] as const) window.addEventListener(event, hide, { capture: true, passive: true })
}
