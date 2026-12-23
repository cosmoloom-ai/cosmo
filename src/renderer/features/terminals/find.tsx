import { IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { useLeave } from '../../kit/leave'
import { t } from '../../lib/i18n'
import styles from './terminal.module.css'

export interface Found {
  total: number
  /** From 1, the newest; 0: none. */
  current: number
  done: boolean
}

interface FindProps {
  words: string
  found: Found
  /** At the bottom, when the match is where the box would be. */
  low: boolean
  onChange: (words: string) => void
  onStep: (older: boolean) => void
  onClose: () => void
}

function countOf({ total, current, done }: Found): string {
  if (!total) return t(done ? 'term.find_none' : 'term.find_searching')
  if (total === 1) return t('term.find_count_one')
  return current ? t('term.find_of', { n: current, total }) : t('term.find_count', { total })
}

/** Finds text in all a terminal shows. Enter goes to older matches, Shift+Enter back. */
export function FindBar({ words, found, low, onChange, onStep, onClose }: FindProps) {
  return (
    <div ref={useLeave<HTMLDivElement>()} className={styles.find} role="search" data-low={low || undefined}>
      <Field
        autoFocus bare small value={words} onChange={onChange} placeholder={t('term.find_placeholder')} aria-label={t('term.find_placeholder')} onEscape={onClose} onEnter={(event) => onStep(!event.shiftKey)}
        onFocus={(event) => event.target.select()}
      />
      {words && <small role="status">{countOf(found)}</small>}
      <IconButton icon="chevron-up" size={24} tip={t('term.find_next')} disabled={!found.total} onClick={() => onStep(true)} />
      <IconButton icon="chevron-down" size={24} tip={t('term.find_previous')} disabled={!found.total} onClick={() => onStep(false)} />
      <IconButton icon="x" size={24} tip={t('common.close')} onClick={onClose} />
    </div>
  )
}
