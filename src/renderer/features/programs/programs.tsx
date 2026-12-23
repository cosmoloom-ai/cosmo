import type { KeyboardEvent } from 'react'
import type { Owner } from '../../../shared/programs'
import { FLOATING } from '../../../shared/terminals'
import { Icon } from '../../kit/icon'
import { AgentGlyph } from '../../kit/status'
import { t } from '../../lib/i18n'
import { closeOverlay, goTo } from '../../lib/nav'
import { inFloating, toggleFloating } from '../terminals/floating'
import { activate } from '../terminals/place'
import styles from './programs.module.css'

export const titleOf = ({ title, n }: Pick<Owner, 'title' | 'n'>): string => title || `${t('term.name')} ${n ?? ''}`.trimEnd()

/** The agent's logo in grey, or a terminal. */
export const OwnerMark = ({ owner: { agent } }: { owner: Owner }) => <span className={styles.mark}>{agent ? <AgentGlyph agent={agent} size={14} /> : <Icon name="terminal" size={14} />}</span>

/** Goes to the session or the terminal. */
export function showOwner({ kind, root, id }: Pick<Owner, 'kind' | 'root' | 'id'>): void {
  if (root === FLOATING) {
    closeOverlay()
    // Once the dialog is gone, which gives the keyboard back to whoever had it.
    requestAnimationFrame(() => {
      activate(FLOATING, id)
      if (!inFloating()) toggleFloating()
    })
  } else goTo(kind === 'session' ? { place: 'task', run: id } : { place: 'terminals', shell: id }, root)
}

/** Up and down go through the rows (`data-row`) of a list, from its search field too. */
export function moveThroughRows(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (!step || (event.target as Element).closest('[popover]')) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
  const at = rows.findIndex((row) => row.contains(document.activeElement))
  if (at < 0 && step < 0) return
  event.preventDefault()
  rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus()
}

/** Enter on a row itself, not on a button in it. */
export const onRowEnter = (act: () => void) => (event: KeyboardEvent<HTMLElement>): void => {
  if (event.key !== 'Enter' || event.target !== event.currentTarget) return
  event.preventDefault()
  act()
}
