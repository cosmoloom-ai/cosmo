import { type PointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '../../../kit/button'
import { t } from '../../../lib/i18n'
import styles from './zoom_stage.module.css'

const LEAST = 0.05
const MOST = 32
const STEP = 1.25
const MARGIN = 24

export interface Zoom {
  /** Times its own size; null: it fits. */
  scale: number | null
  shown: number
  set: (scale: number | null) => void
}
/** The zoom of a picture or a drawing. */
export function useZoom(): Zoom {
  const [scale, set] = useState<number | null>(null)
  return { scale, shown: scale ?? 1, set }
}

/** The buttons for it, in the bar of the file. */
export function ZoomTools({ zoom, fits }: { zoom: Zoom; fits: number }) {
  const now = zoom.scale ?? fits
  const go = (by: number): void => zoom.set(Math.min(MOST, Math.max(LEAST, now * by)))
  return (
    <div className={styles.tools}>
      <IconButton icon="minus" size={26} iconSize={13} tip={t('code.zoom_out')} onClick={() => go(1 / STEP)} />
      <button type="button" data-tip={t('code.fit')} aria-pressed={zoom.scale === null} onClick={() => zoom.set(zoom.scale === null ? 1 : null)} data-testid="zoom">{Math.round(now * 100)}%</button>
      <IconButton icon="plus" size={26} iconSize={13} tip={t('code.zoom_in')} onClick={() => go(STEP)} />
    </div>
  )
}

interface ZoomStageProps {
  /** The size of what is shown; null until it is known. */
  size: { w: number; h: number } | null
  zoom: Zoom
  /** Tells how large it is when it fits. */
  onFit: (scale: number) => void
  /** Small pictures are not blown up to fit. */
  checkered?: boolean
  children: ReactNode
}

/** Shows something at any size: it fits at first, the wheel with Ctrl zooms where the pointer is, and dragging moves it. */
export function ZoomStage({ size, zoom, onFit, checkered, children }: ZoomStageProps) {
  const box = useRef<HTMLDivElement>(null)
  const [fits, setFits] = useState(1)
  /** The point of the picture that stays where it is on the screen, from 0 to 1. */
  const hold = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const now = zoom.scale ?? fits

  useEffect(() => {
    if (!size) return
    const measure = (): void => {
      const { clientWidth, clientHeight } = box.current!
      const scale = Math.min(1, (clientWidth - MARGIN * 2) / size.w, (clientHeight - MARGIN * 2) / size.h)
      const next = Math.max(LEAST, scale)
      setFits(next)
      onFit(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [size, onFit])

  const wheel = useCallback((event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const picture = box.current!.querySelector<HTMLElement>('[data-picture]')!.getBoundingClientRect()
    hold.current = { x: (event.clientX - picture.left) / picture.width, y: (event.clientY - picture.top) / picture.height, left: event.clientX, top: event.clientY }
    zoom.set(Math.min(MOST, Math.max(LEAST, now * Math.exp(-event.deltaY / 200))))
  }, [now, zoom])
  useEffect(() => {
    const element = box.current!
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [wheel])
  useLayoutEffect(() => {
    if (!hold.current) return
    const { x, y, left, top } = hold.current
    const picture = box.current!.querySelector<HTMLElement>('[data-picture]')!.getBoundingClientRect()
    box.current!.scrollBy(picture.left + x * picture.width - left, picture.top + y * picture.height - top)
    hold.current = null
  }, [now])

  const drag = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || (event.target as Element).closest('text')) return
    const element = event.currentTarget
    const [x, y, left, top] = [event.clientX, event.clientY, element.scrollLeft, element.scrollTop]
    element.setPointerCapture(event.pointerId)
    const move = (moved: globalThis.PointerEvent): void => element.scrollTo(left - (moved.clientX - x), top - (moved.clientY - y))
    element.addEventListener('pointermove', move)
    element.addEventListener('lostpointercapture', () => element.removeEventListener('pointermove', move), { once: true })
  }
  return (
    <div ref={box} className={styles.stage} tabIndex={0} onPointerDown={drag} data-zoomed={zoom.scale !== null || undefined}>
      <div className={styles.inner}>
        <div data-picture className={styles.picture} data-checkered={checkered || undefined} style={size ? { width: size.w * now, height: size.h * now } : { visibility: 'hidden' }}>{children}</div>
      </div>
    </div>
  )
}
