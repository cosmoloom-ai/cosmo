import { type ComponentProps, type ElementType, type RefObject, useLayoutEffect, useRef } from 'react'

/** The user wants animations, and somebody can see them. */
export const isMoving = (): boolean => document.documentElement.dataset.motion === 'on' && document.visibilityState === 'visible'

/** Going takes less time than coming: whoever closes something is done with it. */
const FASTER = 1.4
/** More than this is slow to copy; it simply goes. */
const MOST = 3000
/** What lies in it over the window (menus, messages) goes by itself, and pages of others are not shown again. */
const NOT_COPIED = '[popover], iframe, webview, video, audio'

/** By these the app finds its elements, and tests do; what only looks like one must not be found. No style asks for them. */
const NAMES = [
  'id', 'aria-label', 'data-testid', 'data-card', 'data-column', 'data-context', 'data-floating', 'data-glide', 'data-go', 'data-icon', 'data-id', 'data-index', 'data-message-box', 'data-pane', 'data-path',
  'data-picture', 'data-row', 'data-setting', 'data-strip', 'data-task', 'data-tip'
]
/** Nothing is loaded in a document that is on no screen: what a copy shows is there already, or gone. */
const NOWHERE = document.implementation.createHTMLDocument('')

/** What an element looks like, for the eye only: nobody can press it, no screen reader reads it, and it tells no secret. */
export function lookOf(element: HTMLElement): HTMLElement {
  const copy = NOWHERE.importNode(element, true)
  const [olds, news] = [[element, ...element.getElementsByTagName('*')], [copy, ...copy.getElementsByTagName('*')]]
  for (const [i, old] of olds.entries()) {
    const one = news[i]!
    // What is drawn in a picture refers to its parts by their ids.
    if (!(old instanceof SVGElement)) for (const name of NAMES) one.removeAttribute(name)
    if (old instanceof HTMLInputElement && old.type === 'password') {
      one.setAttribute('value', '')
      ;(one as HTMLInputElement).value = '•'.repeat(old.value.length)
    } else if (old instanceof HTMLImageElement || old instanceof HTMLCanvasElement) one.replaceWith(paintingOf(old, one))
  }
  copy.removeAttribute('open')
  copy.removeAttribute('role')
  copy.dataset.leaving = ''
  copy.inert = true
  copy.ariaHidden = 'true'
  return copy
}

/** A picture as it is on screen: its file may be gone by now, and what is painted is in no copy. */
function paintingOf(from: HTMLImageElement | HTMLCanvasElement, copy: Element): HTMLCanvasElement {
  const painting = document.createElement('canvas')
  const [width, height] = from instanceof HTMLImageElement ? [from.naturalWidth, from.naturalHeight] : [from.width, from.height]
  const scale = Math.min(1, (from.clientWidth * devicePixelRatio) / (width || 1))
  Object.assign(painting, { className: copy.getAttribute('class') ?? '', width: width * scale, height: height * scale })
  painting.style.cssText = copy.getAttribute('style') ?? ''
  Object.assign(painting.style, { display: getComputedStyle(from).display, flex: 'none', width: `${from.offsetWidth}px`, height: `${from.offsetHeight}px`, objectFit: getComputedStyle(from).objectFit })
  if (painting.width && painting.height) painting.getContext('2d')?.drawImage(from, 0, 0, painting.width, painting.height)
  return painting
}

/** Where everything in an element is scrolled to: no copy knows it. */
function scrollsOf(element: Element, copy: Element): (readonly [Element, ScrollToOptions])[] {
  const news = [copy, ...copy.getElementsByTagName('*')]
  return [element, ...element.getElementsByTagName('*')].flatMap((old, i) =>
    old.scrollTop || old.scrollLeft ? [[news[i]!, { left: old.scrollLeft, top: old.scrollTop, behavior: 'instant' }] as const] : [])
}

/**
 * Lets something go the way it came: call it while it still stands there, then close it at once. What the user sees for a moment longer is
 * only its look, which plays the animation the element opened with backwards. So nothing waits for an animation. `beside`: where the look is
 * put, when what is around the element goes too.
 */
export function leave(element: HTMLElement, beside: Element = element): void {
  if (!isMoving() || !element.isConnected || element.getElementsByTagName('*').length > MOST) return
  const { width, height, left, top } = element.getBoundingClientRect()
  if (!width || !height) return
  const copy = lookOf(element)
  copy.popover = 'manual'
  // The browser has looks of its own for a popover: a border, a background.
  const { display, padding, borderWidth, borderStyle, borderColor, backgroundColor, color, overflow } = getComputedStyle(element)
  Object.assign(copy.style, {
    display, padding, borderWidth, borderStyle, borderColor, backgroundColor, color, overflow,
    position: 'fixed', inset: 'auto', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, minWidth: '0', maxWidth: 'none', maxHeight: 'none', margin: '0',
    transform: 'none', translate: 'none', positionAnchor: 'auto', positionArea: 'none', positionTryFallbacks: 'none', pointerEvents: 'none'
  })
  const scrolled = scrollsOf(element, copy)
  for (const inside of copy.querySelectorAll(NOT_COPIED)) inside.remove()
  // Beside the element, for the styles that come from around it.
  beside.after(copy)
  // While a menu closes the browser opens nothing else. This is still before the next picture.
  if (element.popover) requestAnimationFrame(() => play(copy, scrolled))
  else play(copy, scrolled)
}

/** Shows the look of something, plays its opening backwards and takes it away. */
function play(copy: HTMLElement, scrolled: (readonly [Element, ScrollToOptions])[]): void {
  // What it lay in went as well.
  if (!copy.isConnected) return
  copy.showPopover()
  for (const [box, to] of scrolled) box.scrollTo(to)
  const ways = copy.getAnimations({ subtree: true }).filter((animation) => {
    const { target } = animation.effect as KeyframeEffect
    if (target !== copy) animation.cancel()
    return target === copy
  })
  for (const way of ways) {
    way.effect!.updateTiming({ delay: 0, fill: 'both' })
    way.playbackRate = FASTER
    way.reverse()
  }
  void Promise.allSettled(ways.map((way) => way.finished)).then(() => copy.remove())
}

/** Lets an element go the way it came when it is no longer drawn. */
export function useLeave<T extends HTMLElement>(given?: RefObject<T | null>): RefObject<T | null> {
  const own = useRef<T>(null)
  const element = given ?? own
  useLayoutEffect(() => {
    const { current } = element
    return () => { if (current) leave(current) }
  }, [element])
  return element
}

type BoxProps<Tag extends ElementType> = ComponentProps<Tag> & { as?: Tag }

/** A box that goes the way it came, for one that is drawn only sometimes. */
export function Leaving<Tag extends ElementType = 'div'>({ as, ...props }: BoxProps<Tag>) {
  const Box: ElementType = as ?? 'div'
  return <Box ref={useLeave()} {...props} />
}
