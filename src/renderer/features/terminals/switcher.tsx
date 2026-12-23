import { useEffect, useEffectEvent, useRef } from 'react'
import type { TerminalTab } from '../../../shared/terminals'
import { t } from '../../lib/i18n'
import { type Leaf, tabName } from './leaves'
import styles from './page.module.css'
import { LeafIcon } from './pane'
import { useLeave } from '../../kit/leave'
import { lastIn, leadOf } from './place'

interface SwitcherProps {
  /** The last used first. */
  tabs: readonly TerminalTab[]
  at: number
  recent: readonly string[]
  leaf: (id: string) => Leaf
  onAt: (at: number) => void
  onDone: (tab: TerminalTab | null) => void
}

/** The tabs by their last use while Ctrl is held: letting go shows the picked one. */
export function Switcher({ tabs, at, recent, leaf, onAt, onDone }: SwitcherProps) {
  const list = useRef<HTMLDivElement>(null)
  const key = useEffectEvent((event: KeyboardEvent): void => {
    const pick = { ArrowDown: at + 1, ArrowUp: at - 1 }[event.key]
    if (event.type === 'keyup' && event.key !== 'Control') return
    if (event.type === 'keydown' && pick === undefined && event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (pick !== undefined) onAt((pick + tabs.length) % tabs.length)
    else onDone(event.key === 'Escape' ? null : tabs[at]!)
  })
  const leave = useEffectEvent(() => onDone(null))
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => key(event)
    const left = (): void => leave()
    window.addEventListener('keydown', listener, true)
    window.addEventListener('keyup', listener, true)
    // Ctrl may be let go in another window.
    window.addEventListener('blur', left)
    return () => {
      window.removeEventListener('keydown', listener, true)
      window.removeEventListener('keyup', listener, true)
      window.removeEventListener('blur', left)
    }
  }, [])
  useEffect(() => void list.current?.children[at]?.scrollIntoView({ block: 'nearest' }), [at])
  return (
    <div ref={useLeave(list)} className={styles.switcher} role="listbox" aria-label={t('tabs.recent')}>
      {tabs.map((tab, i) => {
        const shown = leaf(lastIn(tab, recent))
        return (
          <button key={leadOf(tab)} type="button" role="option" aria-selected={i === at} onClick={() => onDone(tab)}>
            <LeafIcon leaf={shown} /><span className="cut">{tabName(tab, recent, leaf)}</span><small className="cut">{shown.shell?.folder ?? shown.detail}</small>
          </button>
        )
      })}
    </div>
  )
}
