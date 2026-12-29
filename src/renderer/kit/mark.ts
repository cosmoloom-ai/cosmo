import { type RefObject, useLayoutEffect } from 'react'
import { isMoving } from './leave'

/** Where the mark of a choice stands in the box of the choices. */
export interface Place { left: number; top: number; width: number; height: number }
/** A mark, and how it gets there. */
export interface Mark extends Place { slide?: { animation: Animation; from: Place } }

/** A mark that is asked while it slides is somewhere on its way. */
export function placeOf({ slide, ...to }: Mark): Place {
  const rest = 1 - (slide?.animation.effect?.getComputedTiming().progress ?? 1)
  if (!slide || !rest) return to
  const now = (key: keyof Place): number => to[key] + (slide.from[key] - to[key]) * rest
  return { left: now('left'), top: now('top'), width: now('width'), height: now('height') }
}

/** The mark of what is chosen is its `::before`, with its origin at the top left: it slides there from where it was. */
export function slideTo(on: HTMLElement, from: Place, to: Place): Mark {
  const [x, y] = [from.left - to.left, from.top - to.top]
  if ((!x && !y) || !to.width || !to.height || !isMoving()) return to
  const animation = on.animate(
    [{ transform: `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { transform: 'none' }],
    { duration: 200, easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)', pseudoElement: '::before' }
  )
  return { ...to, slide: { animation, from } }
}

/** What the page shows next comes from the side it was chosen on (`arrive` in `base.css`): the left (-1) or the right (1). All that is opened after that just appears. */
export function comeFrom(page: HTMLElement | null | undefined, side: number): void {
  if (!page) return
  delete page.dataset.still
  page.style.setProperty('--from-x', String(side))
  page.onanimationend = ({ animationName }) => {
    if (animationName !== 'arrive') return
    page.style.removeProperty('--from-x')
    page.onanimationend = null
  }
}

/** Where something stands once the page it is on has come in: for what is placed by it only once. */
export function restOf(element: HTMLElement): DOMRect {
  const { x, y, width, height } = element.getBoundingClientRect()
  const page = element.closest('main > *')
  const [right = 0, down = 0] = page ? getComputedStyle(page).translate.split(' ').map((shift) => parseFloat(shift) || 0) : []
  return new DOMRect(x - right, y - down, width, height)
}

/** So long what a page shows at first may take to come: its data is read. It counts from its first picture, which a slow computer draws late. */
const STILL_MS = 600

/** A page that was chosen in a list at the left is there at once: nothing in it moves until it is all there, or used. `shown` says which one it is. */
export function useStill(page: RefObject<HTMLElement | null>, shown: string): void {
  useLayoutEffect(() => {
    const box = page.current!
    box.dataset.still = ''
    const used = new AbortController()
    const over = (): void => {
      delete box.dataset.still
      used.abort()
    }
    let timer: ReturnType<typeof setTimeout>
    const drawn = requestAnimationFrame(() => (timer = setTimeout(over, STILL_MS)))
    for (const use of ['pointerdown', 'keydown']) box.addEventListener(use, over, { capture: true, signal: used.signal })
    return () => {
      cancelAnimationFrame(drawn)
      clearTimeout(timer)
      used.abort()
    }
  }, [page, shown])
}
