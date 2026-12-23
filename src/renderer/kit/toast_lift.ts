import { type RefObject, useLayoutEffect, useRef } from 'react'
import { restOf } from './mark'

/** What stands at the foot of the window now. */
const feet = new Set<HTMLElement>()
let over: HTMLElement | undefined

function lift(): void {
  const { style } = document.documentElement
  const near = [...feet].filter((foot) => !over || over.contains(foot))
  if (!near.length) return void style.removeProperty('--toast-lift')
  const top = Math.min(...near.map((foot) => restOf(foot).top))
  style.setProperty('--toast-lift', `${window.innerHeight - top - 8}px`)
}

/** Over a dialog only its own foot counts: nobody can press what is behind it. */
export function liftOver(dialog: HTMLElement | undefined): void {
  over = dialog
  lift()
}

/** Keeps messages above what stands at the foot of a page: they would lie on the button that is pressed next. */
export function useToastLift<T extends HTMLElement>(): RefObject<T | null> {
  const foot = useRef<T>(null)
  useLayoutEffect(() => {
    const element = foot.current
    if (!element) return
    feet.add(element)
    // It grows with what is written in it.
    const watch = new ResizeObserver(lift)
    watch.observe(element)
    return () => {
      watch.disconnect()
      feet.delete(element)
      lift()
    }
  }, [])
  return foot
}
