import { useMemo, useState } from 'react'
import { blocks, type Choice, sections } from '../../../core/merge_conflicts/text'
import type { ChangeRow, Checkout } from '../../../shared/review'
import { Button } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Empty } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './review.module.css'

/** Unchanged lines shown around a conflict. */
const AROUND = 4

/** A file two sides changed at the same place: each place with both versions, and which one stays. */
export function ConflictView({ at, row: { path, code } }: { at: Checkout; row: ChangeRow }) {
  const text = useLive(live.review.conflicted, { ...at, path })
  const found = useMemo(() => (text ? blocks(text) : []), [text])
  const [asking, setAsking] = useState(false)
  const lines = useMemo(() => text?.split('\n') ?? [], [text])
  if (text === undefined) return null

  // One side deleted the file: there is nothing to choose line by line.
  if (code.includes('D') || text === null) {
    const keep = (kept: boolean): void => void attempt(() => api.review.keepFile(at, path, kept))
    return (
      <Empty icon="file-x" title={t(`review.${{ DU: 'deleted_here', UD: 'deleted_there' }[code] ?? 'deleted_both'}`)} hint={t('review.deleted_hint')}>
        <div className="row gap8">{text !== null && <Button onClick={() => keep(true)}>{t('review.keep_file')}</Button>}<Button onClick={() => keep(false)}>{t('review.delete_file')}</Button></div>
      </Empty>
    )
  }
  const settle = (): void => void attempt(() => api.review.markResolved(at, path))
  if (found.length === 0) return <Empty icon="circle-check" title={t('conflict.all_resolved')} hint={t('review.no_markers')}><Button onClick={settle}>{t('review.mark_resolved')}</Button></Empty>

  const take = async (block: number | null, choice: Choice): Promise<void> => {
    const done = await attempt(() => api.review.resolve(at, path, text, block, choice))
    if (done === false) toast({ title: t('review.moved') })
    // That was the last one: the file is ready.
    else if (done && (block === null || found.length === 1)) settle()
  }
  return (
    <>
      <div className={styles.bar}>
        <span className="grow">{t('review.conflicts_n', { n: found.length })}</span>
        <Button kind="ghost" small onClick={() => void take(null, 'current')}>{t('review.all_ours')}</Button>
        <Button kind="ghost" small onClick={() => void take(null, 'incoming')}>{t('review.all_theirs')}</Button>
        <Button kind="ghost" small onClick={() => setAsking(true)}>{t('review.mark_resolved')}</Button>
      </div>
      {asking && <Confirm title={t('review.resolved_anyway')} text={t('review.resolved_anyway_body', { n: found.length })} action={t('review.mark_resolved')} onClose={() => setAsking(false)} onConfirm={() => api.review.markResolved(at, path)} />}
      <div className={styles.conflict}>
        {found.map((block, i) => {
          const { current, base, incoming } = sections(text, block)
          const after = i === 0 ? 0 : found[i - 1]!.end + 1
          const from = Math.max(after, block.start - AROUND)
          return (
            <div key={`${i} ${block.start}`}>
              {from > after && <div className={styles.skipped}>{t('diff.unchanged', { n: from - after })}</div>}
              <div className={styles.context}>{lines.slice(from, block.start).join('\n')}</div>
              <section className={styles.block} aria-label={t('conflict.block_n', { n: i + 1, line: block.start + 1 })}>
                <Version look={styles.ours!} name={block.current_label} title={t('review.ours')} lines={current} take={() => void take(i, 'current')} />
                {base && <Version look={styles.before!} title={t('conflict.base')} lines={base} />}
                <Version look={styles.theirs!} name={block.incoming_label} title={t('review.theirs')} lines={incoming} take={() => void take(i, 'incoming')} />
                <div className={styles.both}><Button kind="ghost" small onClick={() => void take(i, 'both')}>{t('review.keep_both')}</Button></div>
              </section>
              {i === found.length - 1 && <div className={styles.context}>{lines.slice(block.end + 1, block.end + 1 + AROUND).join('\n')}</div>}
            </div>
          )
        })}
      </div>
    </>
  )
}

/** One version of the place; without `take` only to look at. */
const Version = ({ look, name = '', title, lines, take }: { look: string; name?: string; title: string; lines: readonly string[]; take?: () => void }) => (
  <div className={look}>
    <div className={styles.sideHead}><span>{title}</span><span className="dim cut grow">{name}</span>{take && <Button small onClick={take}>{t('review.keep_this')}</Button>}</div>
    <div className={styles.sideText}>{lines.length > 0 ? lines.join('\n') : <span className="dim">{t('review.nothing_here')}</span>}</div>
  </div>
)
