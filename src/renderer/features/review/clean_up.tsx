import { useCallback, useEffect, useState } from 'react'
import type { Checkout } from '../../../shared/review'
import { Confirm } from '../../kit/dialog'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import styles from './review.module.css'

type Found = Awaited<ReturnType<typeof api.worktrees.inspect>>

/** Asks before the worktree of a task that is done goes, and says what would go with it. */
export function CleanUp({ at: { root, cwd }, branch, onClose }: { at: Checkout; branch: string | null; onClose: () => void }) {
  const [found, setFound] = useState<Found | null>(null)
  const look = useCallback((): Promise<void> => api.worktrees.inspect(root, cwd).then(setFound, (error: Error) => setFound({ dirty: [], ignored: [], unchecked: error.message, agents: [], terminals: 0, archive: false })), [root, cwd])
  useEffect(() => void look(), [look])
  if (!found) return null
  const { dirty, ignored, unchecked, agents, terminals } = found
  const loses = dirty.length > 0 || unchecked !== null
  const remove = async (): Promise<void> => {
    try {
      await api.worktrees.remove(root, cwd, loses)
    } catch (error) {
      // Something was written since the question came: it says now what would be lost.
      await look()
      throw error
    }
    goTo({ place: 'home', view: 'now' }, root)
  }
  return (
    <Confirm danger={loses} careful={loses} title={t('review.clean_title')} text={t('review.clean_text', { branch: branch ?? '' })} action={t(loses ? 'review.clean_anyway' : 'step.clean_up')} onClose={onClose} onConfirm={remove}>
      {agents.length > 0 && <p>{t('review.clean_agents', { names: agents.join(', ') })}</p>}
      {terminals > 0 && <p>{t('review.clean_terminals', { n: terminals })}</p>}
      {unchecked !== null && <p>{t('review.clean_unchecked', { why: unchecked })}</p>}
      {dirty.length > 0 && <><p>{t('review.clean_dirty', { n: dirty.length })}</p><pre className={styles.lost}>{dirty.join('\n')}</pre></>}
      {ignored.length > 0 && <><p>{t('review.clean_ignored')}</p><pre className={styles.lost}>{ignored.join('\n')}</pre></>}
    </Confirm>
  )
}
