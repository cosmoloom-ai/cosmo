import { type ClipboardEvent, type KeyboardEvent, type PointerEvent, useEffect, useRef, useState, type WheelEvent } from 'react'
import { type EmulatorDevice, type EmulatorTouch, pngSize } from '../../../shared/emulator'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { t } from '../../lib/i18n'
import { follow, live } from '../../lib/ipc'
import styles from './emulator.module.css'

interface ScreenProps {
  device: EmulatorDevice
  /** Left out: it can only be looked at. */
  onTouch?: (touch: EmulatorTouch) => void
  /** Whether it is held sideways now. */
  onTurned: (wide: boolean) => void
}

/** Keys a phone has a key for; the rest is typed as text. */
const KEYS: Record<string, string> = { Enter: 'enter', Backspace: 'delete', Tab: 'tab', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
/** Letters typed quickly go together: each command to the device takes a moment. */
const TYPED_TOGETHER_MS = 120
const SCROLLED_TOGETHER_MS = 90
/** Less than this (of the screen) is a tap, however the hand shook. */
const STILL = 0.012

/** The screen of a device that runs: click to tap, drag to swipe, type to type. Followed only while the window can be seen. */
export function Screen({ device: { key, name }, onTouch, onTurned }: ScreenProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [state, setState] = useState<'waiting' | 'there' | { error: string }>('waiting')
  useEffect(() => followScreen(key, canvas.current!, {
    onPicture: ([width, height]) => {
      setState('there')
      onTurned(width > height)
    },
    onError: (error) => setState({ error })
  }), [key, onTurned])
  const hands = useHands(onTouch)
  return (
    <>
      <canvas ref={canvas} className={styles.screen} role="img" aria-label={t('emulator.screen', { name })} tabIndex={onTouch ? 0 : undefined} hidden={state !== 'there'} data-live={onTouch ? '' : undefined} {...hands} />
      {state === 'waiting' && <Busy>{t('emulator.connecting')}</Busy>}
      {typeof state === 'object' && <Empty icon="smartphone" title={t('emulator.no_picture')} hint={state.error} />}
    </>
  )
}

/** Draws every new picture. Hidden windows ask for none. */
function followScreen(key: string, canvas: HTMLCanvasElement, on: { onPicture: (size: [number, number]) => void; onError: (error: string) => void }): () => void {
  let stop: (() => void) | null = null
  let newest = 0
  const draw = async (png: Uint8Array): Promise<void> => {
    const mine = ++newest
    const picture = await createImageBitmap(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
    if (mine === newest) {
      const size = pngSize(png)
      if (canvas.width !== size[0] || canvas.height !== size[1]) [canvas.width, canvas.height] = size
      canvas.getContext('2d')!.drawImage(picture, 0, 0)
      on.onPicture(size)
    }
    picture.close()
  }
  const look = (): void => {
    const visible = document.visibilityState === 'visible'
    if (visible && !stop) {
      stop = follow(live.emulator.screen, key, (update) => {
        if ('error' in update) return on.onError(update.error.message)
        if (!('patch' in update)) return
        if ('error' in update.patch) on.onError(update.patch.error)
        else void draw(update.patch.picture).catch((error: Error) => on.onError(error.message))
      })
    } else if (!visible) {
      stop?.()
      stop = null
    }
  }
  look()
  document.addEventListener('visibilitychange', look)
  return () => {
    document.removeEventListener('visibilitychange', look)
    newest = -1
    stop?.()
  }
}

/** What the mouse and the keyboard do on the screen, as touches. */
function useHands(onTouch: ScreenProps['onTouch']): Partial<Record<string, unknown>> {
  const down = useRef<{ x: number; y: number; at: number } | null>(null)
  const typed = useRef({ text: '', timer: 0 })
  const scrolled = useRef({ x: 0, y: 0, dx: 0, dy: 0, timer: 0 })
  if (!onTouch) return {}

  const place = ({ currentTarget, clientX, clientY }: PointerEvent | WheelEvent): { x: number; y: number } => {
    const box = currentTarget.getBoundingClientRect()
    return { x: clamp((clientX - box.left) / box.width), y: clamp((clientY - box.top) / box.height) }
  }
  const type = (text: string): void => {
    typed.current.text += text
    window.clearTimeout(typed.current.timer)
    typed.current.timer = window.setTimeout(flush, TYPED_TOGETHER_MS)
  }
  const flush = (): void => {
    const { text } = typed.current
    window.clearTimeout(typed.current.timer)
    typed.current.text = ''
    if (text) onTouch({ name: 'type', text })
  }
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      down.current = { ...place(event), at: performance.now() }
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const from = down.current
      down.current = null
      if (!from) return
      const to = place(event)
      const duration = Math.round(performance.now() - from.at)
      const isStill = Math.hypot(to.x - from.x, to.y - from.y) < STILL
      // Held in one place, it is a long press.
      if (isStill && duration < 450) onTouch({ name: 'tap', x: from.x, y: from.y })
      else onTouch({ name: 'swipe', x1: from.x, y1: from.y, x2: isStill ? from.x : to.x, y2: isStill ? from.y : to.y, duration: Math.max(duration, 80) })
    },
    onPointerCancel: () => (down.current = null),
    onWheel(event: WheelEvent<HTMLElement>) {
      const box = event.currentTarget.getBoundingClientRect()
      const now = scrolled.current
      if (!now.timer) Object.assign(now, place(event), { dx: 0, dy: 0 })
      now.dx += event.deltaX / box.width
      now.dy += event.deltaY / box.height
      now.timer ||= window.setTimeout(() => {
        now.timer = 0
        const [x2, y2] = [clamp(now.x - now.dx), clamp(now.y - now.dy)]
        if (Math.hypot(x2 - now.x, y2 - now.y) >= STILL) onTouch({ name: 'swipe', x1: now.x, y1: now.y, x2, y2, duration: 150 })
      }, SCROLLED_TOGETHER_MS)
    },
    onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return
      const key = KEYS[event.key]
      if (!key && event.key.length !== 1) return
      event.preventDefault()
      event.stopPropagation()
      if (!key) return type(event.key)
      flush()
      onTouch({ name: 'key', key })
    },
    onPaste(event: ClipboardEvent) {
      const text = event.clipboardData.getData('text/plain')
      if (!text) return
      event.preventDefault()
      flush()
      onTouch({ name: 'type', text })
    }
  }
}

const clamp = (part: number): number => Math.min(Math.max(part, 0), 1)
