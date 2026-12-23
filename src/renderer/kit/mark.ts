import { type RefObject, useLayoutEffect, useRef } from 'react'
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

/**
 * What the page shows next comes from where it was chosen (`arrive` in `base.css`): `x` from the left (-1) or the right (1), `y` from above
 * or below. With `y` it is another page, whose head comes in too. All that is opened after that just appears.
 */
export function comeFrom(page: HTMLElement | null | undefined, way: { x: number } | { y: number }): void {
  if (!page) return
  const isNew = 'y' in way
  page.style.setProperty('--from-x', String(isNew ? 0 : way.x))
  page.style.setProperty('--from-y', String(isNew ? way.y : 0))
  page.toggleAttribute('data-new', isNew)
  page.onanimationend = ({ animationName }) => {
    if (animationName !== 'arrive') return
    page.style.removeProperty('--from-x')
    page.style.removeProperty('--from-y')
    page.removeAttribute('data-new')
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

/**
 * For a list that marks the page on screen (`aria-current="page"`): the mark slides to the next one, and what `pageOf` finds comes from
 * there, from below when it stands further down. `shown` says which one it is.
 */
export function useMarked<T extends HTMLElement>(shown: string, pageOf: () => HTMLElement | null | undefined): RefObject<T | null> {
  const list = useRef<T>(null)
  const last = useRef<{ shown: string; mark: Mark | null } | null>(null)
  useLayoutEffect(() => {
    const name = list.current!.querySelector<HTMLElement>('[aria-current="page"]')
    // Of a row with more in it than its name the whole is marked.
    const on = name?.closest<HTMLElement>('[data-on]') ?? name
    const [edge, box] = [list.current!.getBoundingClientRect(), on?.getBoundingClientRect()]
    const to = box ? { left: box.left - edge.left, top: box.top - edge.top, width: box.width, height: box.height } : null
    const before = last.current
    if (!before || before.shown === shown) {
      if (before?.mark?.slide?.animation.playState !== 'running') last.current = { shown, mark: to }
      return
    }
    const was = before.mark && placeOf(before.mark)
    last.current = { shown, mark: on && to && was ? slideTo(on, was, to) : to }
    comeFrom(pageOf(), { y: was && to ? Math.sign(to.top - was.top) : 0 })
  })
  return list
}
