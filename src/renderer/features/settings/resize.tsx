import { type KeyboardEvent, type PointerEvent, type RefObject, useRef } from 'react'
import { t } from '../../lib/i18n'
import { setPrefs, usePrefs } from '../../lib/prefs'
import styles from './settings.module.css'

type Size = readonly [width: number, height: number]
const NORMAL: Size = [980, 700]
const LEAST: Size = [720, 480]
/** What is left of the window around the dialog. */
const AROUND: Size = [32, 48]
const KEY_STEP = 32

const within = ([width, height]: Size): Size => [
  Math.round(Math.max(LEAST[0], Math.min(width, innerWidth - AROUND[0]))),
  Math.round(Math.max(LEAST[1], Math.min(height, innerHeight - AROUND[1])))
]
const place = (box: HTMLElement, [width, height]: Size): void => {
  box.style.setProperty('--w', `${width}px`)
  box.style.setProperty('--h', `${height}px`)
}

export const useSettingsSize = (): Size => usePrefs((prefs) => prefs.settings_size) ?? NORMAL

/** The edges that can be dragged: which way each makes the dialog larger. */
const EDGES = [['top', 0, -1], ['right', 1, 0], ['bottom', 0, 1], ['left', -1, 0]] as const

/** The edges and the corner that resize the settings. The dialog stays in the middle, so it grows on both sides at once. */
export function Resize({ box }: { box: RefObject<HTMLDivElement | null> }) {
  const saved = useSettingsSize()
  const now = useRef(saved)
  const grow = (from: Size, dx: number, dy: number): void => {
    now.current = within([from[0] + 2 * dx, from[1] + 2 * dy])
    place(box.current!, now.current)
  }
  const save = (): void => void setPrefs({ settings_size: [...now.current] })
  const drag = (event: PointerEvent<HTMLElement>, x: number, y: number): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const handle = event.currentTarget
    const from = within([box.current!.offsetWidth, box.current!.offsetHeight])
    const [startX, startY] = [event.clientX, event.clientY]
    now.current = from
    handle.setPointerCapture(event.pointerId)
    const move = (at: globalThis.PointerEvent): void => grow(from, (at.clientX - startX) * x, (at.clientY - startY) * y)
    handle.addEventListener('pointermove', move)
    handle.addEventListener('lostpointercapture', () => {
      handle.removeEventListener('pointermove', move)
      if (now.current !== from) save()
    }, { once: true })
  }
  const byKey = (event: KeyboardEvent): void => {
    const by = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key]
    if (!by) return
    event.preventDefault()
    grow(within([box.current!.offsetWidth, box.current!.offsetHeight]), (by[0]! * KEY_STEP) / 2, (by[1]! * KEY_STEP) / 2)
    save()
  }
  const reset = (): void => {
    place(box.current!, NORMAL)
    void setPrefs({ settings_size: null })
  }
  return (
    <>
      {EDGES.map(([edge, x, y]) => <div key={edge} className={styles.edge} data-edge={edge} onPointerDown={(event) => drag(event, x, y)} />)}
      <div role="separator" tabIndex={0} aria-label={t('settings.resize')} data-testid="settings-corner" className={styles.edge} data-edge="corner" onPointerDown={(event) => drag(event, 1, 1)} onKeyDown={byKey} onDoubleClick={reset} />
    </>
  )
}
