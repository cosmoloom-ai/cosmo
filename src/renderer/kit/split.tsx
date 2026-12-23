import type { KeyboardEvent, PointerEvent } from 'react'
import styles from './split.module.css'

interface GripProps {
  /** `vertical`: an upright line that moves left and right. */
  orientation: 'vertical' | 'horizontal'
  label: string
  /** Called while it is dragged, with the pointer's distance from where the drag began. Change styles here, not React state. */
  onDrag: (delta: number) => void
  onStart?: () => void
  /** The drag ended (or a key moved it): keep the result. */
  onEnd: () => void
  onDoubleClick?: () => void
}

const KEY_STEP = 16

/** The line between two panes that resizes them. */
export function Grip({ orientation, label, onDrag, onStart, onEnd, onDoubleClick }: GripProps) {
  const upright = orientation === 'vertical'
  const at = (event: PointerEvent | globalThis.PointerEvent): number => (upright ? event.clientX : event.clientY)
  const start = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const grip = event.currentTarget
    const from = at(event)
    let frame = 0
    let delta = 0
    grip.setPointerCapture(event.pointerId)
    grip.dataset.dragging = ''
    onStart?.()
    const move = (moved: globalThis.PointerEvent): void => {
      delta = at(moved) - from
      frame ||= requestAnimationFrame(() => {
        frame = 0
        onDrag(delta)
      })
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('lostpointercapture', () => {
      grip.removeEventListener('pointermove', move)
      if (frame) cancelAnimationFrame(frame)
      delete grip.dataset.dragging
      onDrag(delta)
      onEnd()
    }, { once: true })
  }
  const byKey = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: -KEY_STEP, ArrowUp: -KEY_STEP, ArrowRight: KEY_STEP, ArrowDown: KEY_STEP }[event.key]
    if (step === undefined || upright !== (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return
    event.preventDefault()
    onStart?.()
    onDrag(step)
    onEnd()
  }
  return <div role="separator" tabIndex={0} aria-orientation={orientation} aria-label={label} className={styles.grip} onPointerDown={start} onKeyDown={byKey} onDoubleClick={onDoubleClick} />
}
