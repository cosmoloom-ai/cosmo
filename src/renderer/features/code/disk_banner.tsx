import { useState } from 'react'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Leaving } from '../../kit/leave'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { type Doc, useDocInfo } from './doc'
import { goToConflict, accept } from './editor/conflicts'
import styles from './file_view.module.css'

interface DiskBannerProps {
  doc: Doc
  comparing: boolean
  onCompare: (on: boolean) => void
}

/** Says why a file is not saved at the moment, with the ways out. */
export function DiskBanner({ doc, comparing, onCompare }: DiskBannerProps) {
  const { disk, opened } = useDocInfo(doc)
  /** The news on the disk the user has seen and put away. */
  const [seen, setSeen] = useState(-1)
  if (opened?.kind === 'text' && opened.readOnly) return <Leaving className={styles.banner} role="status"><Icon name="info" /><p>{t('code.read_only')}</p></Leaving>
  if (!disk?.held || disk.held === 'merging' || disk.revision === seen) return null
  const act = (work: () => Promise<void>) => () => {
    onCompare(false)
    void attempt(work)
  }
  const { held, problem } = disk
  return (
    <Leaving className={styles.banner} role="alert" data-tone={held === 'failed' ? 'err' : 'wait'} data-testid="disk-banner">
      <Icon name={held === 'failed' ? 'circle-x' : 'info'} />
      <p>{held === 'changed' ? t('code.changed_on_disk') : held === 'gone' ? t('code.gone_on_disk') : t('code.save_failed', { error: problem ?? '' })}</p>
      {held === 'changed' && <>
        <Button small aria-pressed={comparing} onClick={() => onCompare(!comparing)}>{t(comparing ? 'code.hide_compare' : 'code.compare')}</Button>
        <Button small onClick={act(doc.merge)}>{t('code.merge')}</Button>
        <Button small kind="ghost" tip={t('code.reload_hint')} onClick={act(doc.reload)}>{t('code.reload')}</Button>
        <Button small kind="ghost" tip={t('code.overwrite_hint')} onClick={act(doc.overwrite)}>{t('code.overwrite')}</Button>
      </>}
      {held === 'gone' && <Button small onClick={act(doc.overwrite)}>{t('code.save_again')}</Button>}
      {held === 'failed' && <Button small onClick={act(doc.save)}>{t('code.try_again')}</Button>}
      <IconButton icon="x" size={26} tip={t('code.keep')} onClick={() => { onCompare(false); setSeen(disk.revision) }} />
    </Leaving>
  )
}

/** The merge conflicts of a text: how many are left, going from one to the next, and one answer for all. */
export function ConflictBar({ doc, count }: { doc: Doc; count: number }) {
  const all = (choice: 'current' | 'incoming') => () => doc.view && doc.dispatch(accept(doc.view.state, null, choice))
  const go = (back: boolean) => () => doc.view && goToConflict(doc.view, back)
  return (
    <Leaving className={styles.banner} data-tone="wait" role="status" data-testid="conflict-bar">
      <Icon name="git-merge" />
      <p>{t(count === 1 ? 'conflict.unresolved_one' : 'conflict.unresolved_n', { n: count })}</p>
      <IconButton icon="arrow-up" size={26} tip={t('conflict.prev')} onClick={go(true)} />
      <IconButton icon="arrow-down" size={26} tip={t('conflict.next')} onClick={go(false)} />
      <div>
        <Button small onClick={all('current')}>{t('conflict.accept_all_current')}</Button>
        <Button small onClick={all('incoming')}>{t('conflict.accept_all_incoming')}</Button>
      </div>
    </Leaving>
  )
}
