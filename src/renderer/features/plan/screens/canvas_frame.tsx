import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ScreenKey, ScreensState } from '../../../../shared/screens'
import { useCommand } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { currentTheme, onTheme } from '../../../lib/theme'
import styles from './screens.module.css'

/** What the page with the screens says to the window. The screens in it are pages of agents: what they could send in its name is only ever a name or a place. */
export type FromCanvas =
  | { type: 'ready' }
  | { type: 'select'; name: string | null }
  | { type: 'fullscreen'; name: string | null }
  | { type: 'move'; name: string; x: number; y: number }
  | { type: 'layout'; places: { name: string; x: number; y: number }[] }
  | { type: 'point'; screen: string; x: number; y: number; on: string }
  | { type: 'note'; id: string }
  | { type: 'open'; url: string }
  | { type: 'escape' }

export interface CanvasCalls {
  call: (name: 'select' | 'focus' | 'fullscreen' | 'fit' | 'show' | 'back' | 'forward' | 'reload', ...args: unknown[]) => void
}

/** The parts of what the page shows that are the window's. */
export interface CanvasExtra {
  selected: string | null
  /** Screens an agent is changing. */
  busy: string[]
  /** Screens that are being designed, as frames where they will be. */
  pending: { key: string; title: string; device: string; deviceLabel: string; w: number; h: number }[]
  notes: { id: string; screen: string; n: number; x: number | null; y: number | null }[]
  note: string | null
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Takes a message only when it has the form the page sends. */
function read(data: unknown): FromCanvas | null {
  if (typeof data !== 'object' || data === null) return null
  const m = data as Record<string, unknown>
  switch (m.type) {
    case 'ready': case 'escape': return { type: m.type }
    case 'select': case 'fullscreen': return m.name === null || isText(m.name) ? { type: m.type, name: m.name } : null
    case 'move': return isText(m.name) && isNumber(m.x) && isNumber(m.y) ? { type: 'move', name: m.name, x: m.x, y: m.y } : null
    case 'layout': return Array.isArray(m.places) ? { type: 'layout', places: m.places.filter((place) => isText(place?.name) && isNumber(place.x) && isNumber(place.y)) } : null
    case 'point': return isText(m.screen) && isNumber(m.x) && isNumber(m.y) && isText(m.on) ? { type: 'point', screen: m.screen, x: m.x, y: m.y, on: m.on.slice(0, 200) } : null
    case 'note': return isText(m.id) ? { type: 'note', id: m.id } : null
    case 'open': return isText(m.url) ? { type: 'open', url: m.url } : null
    default: return null
  }
}

/**
 * The screens, live, in a page of their own: another origin than the window, in a sandbox, so that nothing in them can reach the app. The
 * two sides only send each other messages.
 */
export function CanvasFrame({ state, extra, onMessage, ref }: { state: ScreensState; extra: CanvasExtra; onMessage: (message: FromCanvas) => void; ref: Ref<CanvasCalls> }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const { colors } = useSyncExternalStore(onTheme, currentTheme)
  const said = useRef(onMessage)
  useEffect(() => {
    said.current = onMessage
  })
  const send = (name: string, ...args: unknown[]): void => frame.current?.contentWindow?.postMessage({ call: name, args }, '*')
  useImperativeHandle(ref, () => ({ call: (name, ...args) => send(name, ...args) }), [])
  useEffect(() => {
    const hear = ({ source, data }: MessageEvent): void => {
      if (source !== frame.current?.contentWindow) return
      const message = read(data)
      if (!message) return
      if (message.type === 'ready') setReady(true)
      said.current(message)
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])
  // The shortcuts of the app work while the keyboard is in a screen.
  useCommand('keys.press', (key) => void frame.current?.dispatchEvent(new KeyboardEvent('keydown', { ...(key as ScreenKey), bubbles: true, cancelable: true })))
  // The page knows a few colours: the ink marks what is chosen, for the accent colour is only for what waits for the user.
  const theme = useMemo(() => ({ bg: colors.sheet, dot: colors['line-strong'], fg: colors.fg, muted: colors.fg3, accent: colors.fg2, chrome: colors.card, line: colors.active }), [colors])
  useEffect(() => {
    if (ready) send('update', { ...state.canvas, ...extra, bare: true, theme })
  }, [ready, state.canvas, extra, theme])
  return <iframe ref={frame} className={styles.canvas} src={state.page} sandbox="allow-scripts allow-same-origin allow-forms" title={t('plan.view.screens')} />
}
