import { type RefObject, useLayoutEffect, useRef } from 'react'
import { isMoving, lookOf } from './leave'

/** How what changes its place gets there. */
export const GLIDE = { duration: 220, easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)' }
/** More than this at once is another view, not a change to follow with the eye. */
const MOST = 24

const AWAY = { opacity: 0, transform: 'translateY(8px) scale(0.97)' }

interface Place {
  row: HTMLElement
  /** What it stood in. */
  parent: HTMLElement
  lane: string | undefined
  left: number
  top: number
  width: number
  height: number
}

/** The look of a row that is gone fades where it stood; the others move over it. */
function fade({ row, parent, left, top, width, height }: Place): void {
  if (!parent.isConnected) return
  const look = lookOf(row)
  Object.assign(look.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, margin: '0', pointerEvents: 'none' })
  parent.append(look)
  look.animate([{}, AWAY], { ...GLIDE, duration: GLIDE.duration / 2, fill: 'forwards' }).onfinish = () => look.remove()
}

/**
 * Rows marked with `data-glide` (their key) glide to their new place when the list changes, and new ones come in. One that goes to
 * another `data-lane` comes in there: a lane that scrolls would cut it off on its way. One that is gone fades where it stood, so what the
 * rows scroll in has to be positioned. A new `scene` (another filter, another look) is simply shown.
 */
export function useGlide<T extends HTMLElement>(scene: string): RefObject<T | null> {
  const box = useRef<T>(null)
  const before = useRef<{ scene: string; places: Map<string, Place> } | null>(null)
  useLayoutEffect(() => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>('[data-glide]') ?? [])]
    // Unlike a rectangle on the screen, these know nothing of a glide that still goes on, nor of scrolling.
    const places = new Map(rows.map((row) => [row.dataset.glide!, { row, parent: row.parentElement!, lane: row.closest<HTMLElement>('[data-lane]')?.dataset.lane, left: row.offsetLeft, top: row.offsetTop, width: row.offsetWidth, height: row.offsetHeight }]))
    const last = before.current
    before.current = { scene, places }
    if (!last || last.scene !== scene || !isMoving()) return
    const changed = rows.filter((row) => {
      const [was, is] = [last.places.get(row.dataset.glide!), places.get(row.dataset.glide!)!]
      return !was || was.lane !== is.lane || was.left !== is.left || was.top !== is.top
    })
    const gone = [...last.places].filter(([key]) => !places.has(key))
    if (changed.length + gone.length > MOST) return
    for (const [, place] of gone) fade(place)
    for (const row of changed) {
      const [was, is] = [last.places.get(row.dataset.glide!), places.get(row.dataset.glide!)!]
      const from = was && was.lane === is.lane ? { transform: `translate(${was.left - is.left}px, ${was.top - is.top}px)` } : AWAY
      row.animate([from, {}], GLIDE)
    }
  })
  return box
}

/** The boxes of a stack that hangs in the window move over when one comes or goes. */
export function useShift(stack: HTMLElement): void {
  const before = useRef(new Map<Element, number>())
  useLayoutEffect(() => {
    const now = new Map([...stack.querySelectorAll(':scope > :not([data-leaving])')].map((box) => [box, box.getBoundingClientRect().top]))
    if (isMoving()) {
      for (const [box, top] of now) {
        const was = before.current.get(box) ?? top
        if (Math.abs(was - top) > 1) box.animate([{ translate: `0 ${was - top}px` }, {}], GLIDE)
      }
    }
    before.current = now
  })
}

/** Scrolls a row of tabs so that one is in view: by the place it goes to, not by where it is on its way there. */
export function bringIntoView(row: HTMLElement | null, tab = row?.querySelector<HTMLElement>('[aria-selected="true"]')): void {
  if (!row || !tab) return
  const [from, to] = [tab.offsetLeft, tab.offsetLeft + tab.offsetWidth]
  if (from < row.scrollLeft) row.scrollLeft = from
  else if (to > row.scrollLeft + row.clientWidth) row.scrollLeft = to - row.clientWidth
}
