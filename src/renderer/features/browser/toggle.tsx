import { useCallback, useState, useSyncExternalStore } from 'react'
import { useKeys } from '../../lib/commands'
import { cx } from '../../kit/cx'
import { StatusDot } from '../../kit/status'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import styles from './toggle.module.css'

/** The worktrees whose browser stands beside their talk, also when Cosmo starts again. */
const NAME = 'browsers beside tasks'
const MOST = 100
let shown: readonly string[] = JSON.parse(localStorage.getItem(NAME) ?? '[]') as string[]
const listeners = new Set<() => void>()
const follow = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// A task can be in a window of its own: they keep one list.
window.addEventListener('storage', ({ key, newValue }) => {
  if (key !== NAME) return
  shown = JSON.parse(newValue ?? '[]') as string[]
  for (const listener of listeners) listener()
})

/** Whether a worktree's browser is shown. In a narrow page it takes the talk's place, so there it comes only when it is asked for. */
export function useBrowserShown(root: string, cwd: string, isNarrow: boolean): [boolean, (show: boolean) => void] {
  const id = `${root} ${cwd}`
  const kept = useSyncExternalStore(follow, () => shown.includes(id))
  const [asked, setAsked] = useState(false)
  const show = useCallback((on: boolean) => {
    setAsked(on)
    if (isNarrow && on) return
    shown = [...shown.filter((other) => other !== id), ...(on ? [id] : [])].slice(-MOST)
    localStorage.setItem(NAME, JSON.stringify(shown))
    for (const listener of listeners) listener()
  }, [id, isNarrow])
  return [isNarrow ? asked : kept, show]
}

/** The button of the browser in a task's head. While it is closed it says that an agent is at work in it. */
export function BrowserToggle({ root, cwd, on, onToggle, className }: { root: string; cwd: string; on: boolean; onToggle: () => void; className?: string }) {
  const keys = useKeys('browser.toggle')
  const acting = useLive(live.browser.state, { root, cwd })?.acting ?? null
  const used = acting && !acting.paused && !on ? t('browser.uses', { agent: acting.name }) : null
  return (
    <button type="button" className={cx(className, styles.toggle)} aria-pressed={on} data-tip={used ?? keys ?? undefined} onClick={onToggle}>
      {used && <StatusDot status="working" label={used} />}{t('task.browser')}
    </button>
  )
}
