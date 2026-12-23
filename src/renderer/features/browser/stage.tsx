import { type ReactNode, useEffect, useRef, useState } from 'react'
import { type BrowserKey, type BrowserState, type Fit, fit } from '../../../shared/browser'
import type { ScreenKey } from '../../../shared/screens'
import { Button } from '../../kit/button'
import { restOf } from '../../kit/mark'
import { Empty } from '../../kit/text'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useFloatingShown } from '../terminals/floating'
import styles from './browser.module.css'
import { coverOf, followCovers } from './cover'

/** A key came from the page and not from the window. */
let fromPage = false
export const isFromPage = (): boolean => fromPage

/**
 * The place of the page. The page itself is not in here: the main process lays it over this element, and follows it. While something of
 * the window lies over that, a still picture of the page takes its place.
 */
export function Stage({ at, state, children }: { at: BrowserKey; state: BrowserState; children?: (fitted: Fit) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const settle = useRef(() => {})
  /** Asks for the page again. `takes`: also when another window shows it. */
  const askAgain = useRef((_takes: boolean) => {})
  const [elsewhere, setElsewhere] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const floating = useFloatingShown()
  const { root, cwd } = at

  useEffect(() => {
    const key = { root, cwd }
    const [element, image] = [box.current!, picture.current!]
    let told = ''
    let cut: number | 'all' = 0
    let turn = 0
    let closed = false
    let takes = false

    const place = async (next: number | 'all'): Promise<void> => {
      const { x, y, width, height } = restOf(element)
      const rect = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
      const says = JSON.stringify([rect, next])
      if (told === says || rect.width < 1 || rect.height < 1) return
      told = says
      cut = next
      const isHere = await api.browser.place(key, rect, next, takes)
      takes = false
      if (!closed) setElsewhere(!isHere)
    }
    const drawStill = async (): Promise<void> => {
      const bytes = await api.browser.still(key).catch(() => null)
      if (!bytes) return image.removeAttribute('src')
      const old = image.src
      image.src = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
      if (old) URL.revokeObjectURL(old)
      await image.decode().catch(() => {})
    }
    settle.current = async () => {
      const mine = ++turn
      const next = coverOf(restOf(element))
      // The picture is there before the page goes, so nothing flickers.
      if (next !== 0 && (cut === 0 || (next === 'all' && cut !== 'all'))) await drawStill()
      if (closed || mine !== turn) return
      const wasCovered = cut === 'all'
      await place(next)
      if (closed || mine !== turn || next !== 0) return
      if (wasCovered && document.hasFocus() && (document.activeElement === element || document.activeElement === document.body)) void api.browser.focus(key)
      if (!image.src) return
      URL.revokeObjectURL(image.src)
      image.removeAttribute('src')
    }
    askAgain.current = (now) => {
      told = ''
      takes = now
      settle.current()
    }
    const again = (): void => settle.current()
    const sizes = new ResizeObserver(() => {
      setSize({ width: element.clientWidth, height: element.clientHeight })
      again()
    })
    sizes.observe(element)
    window.addEventListener('resize', again)
    const stop = followCovers(again)
    return () => {
      closed = true
      stop()
      sizes.disconnect()
      window.removeEventListener('resize', again)
      if (image.src) URL.revokeObjectURL(image.src)
      void api.browser.hide(key)
    }
  }, [root, cwd])
  // It can be moved without another size: a bar came over it, the terminal that floats was opened.
  useEffect(() => void settle.current(), [floating, state.tabs.length])
  // Another window took it, or gave it back.
  useEffect(() => askAgain.current(false), [state.window])

  useCommand('keys.press', (payload) => {
    if (!box.current) return false
    fromPage = true
    try {
      box.current.dispatchEvent(new KeyboardEvent('keydown', { ...(payload as ScreenKey), bubbles: true, cancelable: true }))
    } finally {
      fromPage = false
    }
    return true
  })
  // The page took the keyboard: a press in it closes what a press in the window would.
  useCommand('browser.focused', () => {
    for (const open of document.querySelectorAll<HTMLElement>('[popover=auto]:popover-open')) open.hidePopover()
    return true
  })

  const fitted = fit(size, state.device, state.zoom)
  const { view } = fitted
  const isDevice = state.device !== 'full'
  return (
    <div ref={box} className={styles.stage} data-testid="browser-stage" data-device={isDevice || undefined} tabIndex={0} role="group" aria-label={state.tabs.find(({ id }) => id === state.active)?.title || t('browser.title')} onFocus={(event) => event.target === event.currentTarget && void api.browser.focus(at)}>
      {isDevice && !elsewhere && <span className={styles.device} style={{ left: view.x, top: view.y, width: view.width, height: view.height }} />}
      <img ref={picture} alt="" className={styles.still} style={{ left: view.x, top: view.y, width: view.width, height: view.height }} />
      {elsewhere && (
        <div className={styles.elsewhere}><Empty icon="app-window" title={t('browser.elsewhere')}><Button onClick={() => askAgain.current(true)}>{t('browser.show_here')}</Button></Empty></div>
      )}
      {size.width > 0 && !elsewhere && children?.(fitted)}
    </div>
  )
}
