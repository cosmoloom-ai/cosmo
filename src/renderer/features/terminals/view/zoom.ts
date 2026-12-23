import { api } from '../../../lib/ipc'
import type { TerminalSettings } from '../../../../core/term_settings'

const [LEAST, MOST, STEP] = [0.5, 3, 0.1]

/** What Cmd or Ctrl with + (or =), - and 0 make of the size of all terminals; null for other keys. */
export function zoomBy(event: KeyboardEvent, { zoom }: TerminalSettings): number | null {
  if (event.altKey) return null
  const next = event.key === '+' || event.key === '=' ? zoom + STEP : event.key === '-' && !event.shiftKey ? zoom - STEP : event.key === '0' && !event.shiftKey ? 1 : null
  return next === null ? null : Math.round(Math.min(Math.max(next, LEAST), MOST) * 10) / 10
}
export const setZoom = (zoom: number): void => void api.terminalSettings.set({ zoom }).catch(() => {})
