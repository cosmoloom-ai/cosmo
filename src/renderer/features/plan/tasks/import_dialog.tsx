import { useMemo, useState } from 'react'
import { tasksFromMarkdown } from '../../../../shared/task_markdown'
import type { IssueSource } from '../../../../shared/launch'
import type { TaskDraft } from '../../../../shared/tasks'
import { Button } from '../../../kit/button'
import { CheckBox, Segments } from '../../../kit/choice'
import { Dialog } from '../../../kit/dialog'
import { Field, TextArea } from '../../../kit/field'
import { VirtualList } from '../../../kit/list'
import { WorkingDots } from '../../../kit/status'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { counted } from '../overview/names'
import styles from './import_dialog.module.css'

const NO_SOURCES: readonly IssueSource[] = []
const MARKDOWN = 'markdown'
const ROW = 32

/** Tasks from elsewhere: a Markdown list, or issues of the repository and the trackers that are connected. */
export function ImportDialog({ root, onClose }: { root: string; onClose: () => void }) {
  const sources = useLive(live.launch.issues, root) ?? NO_SOURCES
  const known = useLive(live.tasks.list, root) ?? []
  const [from, setFrom] = useState<string>(MARKDOWN)
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [off, setOff] = useState<ReadonlySet<number>>(new Set())
  const [issues, setIssues] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const drafts = useMemo(() => tasksFromMarkdown(text), [text])
  const source = sources.find(({ id }) => id === from)
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const rows = (source?.rows ?? []).filter(({ kind, label, title }) => kind === 'issue' && words.every((word) => `${label} ${title}`.toLocaleLowerCase().includes(word)))
  const chosen = drafts.filter((_, at) => !off.has(at))
  const count = from === MARKDOWN ? chosen.length : issues.size

  const flip = <T,>(all: ReadonlySet<T>, one: T): Set<T> => {
    const next = new Set(all)
    if (!next.delete(one)) next.add(one)
    return next
  }
  const add = async (list: TaskDraft[], skipped: number): Promise<void> => {
    if (list.length) await api.tasks.add(root, list)
    toast({ title: counted('plan.imported', list.length), detail: skipped ? counted('plan.imported_before', skipped) : undefined, tone: 'ok' })
    onClose()
  }
  const go = async (): Promise<void> => {
    setBusy('')
    await attempt(async () => {
      if (from === MARKDOWN) return add(chosen, 0)
      const wanted = (source?.rows ?? []).filter(({ id }) => issues.has(id))
      const made: TaskDraft[] = []
      for (const [at, row] of wanted.entries()) {
        setBusy(`${at + 1}/${wanted.length}`)
        const { title, text: detail, url } = await api.forge.brief({ root, cwd: source!.cwd, id: row.id }, 'issue')
        made.push({ title, detail, source: url })
      }
      // An issue that is a task already is not taken twice.
      const fresh = made.filter(({ source: url }) => !known.some((task) => task.source === url))
      return add(fresh, made.length - fresh.length)
    })
    setBusy(null)
  }
  return (
    <Dialog
      keep title={t('plan.import_title')} width={620} onClose={onClose}
      footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!count || busy !== null} onClick={() => void go()}>{busy ? t('plan.importing', { at: busy }) : counted('plan.import_n', count)}</Button></>}
    >
      <div className={styles.import}>
        <Segments label={t('plan.import_from')} value={from} onChange={(next) => { setFrom(next); setIssues(new Set()); setQuery('') }} items={[{ value: MARKDOWN, label: 'Markdown' }, ...sources.map(({ id, name }) => ({ value: id, label: name }))]} />
        {from === MARKDOWN ? (
          <>
            <TextArea autoFocus className="mono" rows={8} maxRows={12} value={text} onChange={(next) => { setText(next); setOff(new Set()) }} placeholder={t('plan.import_placeholder')} aria-label="Markdown" />
            {drafts.length > 0 && (
              <div className={styles.list}>
                <VirtualList items={drafts} keyOf={(_, at) => at} rowHeight={ROW}>
                  {({ title, criteria = [], status }, at) => (
                    <div className={styles.row}><CheckBox on={!off.has(at)} onChange={() => setOff(flip(off, at))}><span className="cut">{title}</span></CheckBox>{criteria.length > 0 && <small>{counted('plan.criteria', criteria.length)}</small>}{status === 'done' && <small>{t('status.done')}</small>}</div>
                  )}
                </VirtualList>
              </div>
            )}
          </>
        ) : (
          <>
            <Field autoFocus icon="search" value={query} onChange={setQuery} placeholder={t('plan.search')} aria-label={t('plan.search')} />
            {source?.error && <p role="alert" className={styles.error}>{source.error}</p>}
            {source && !source.rows && <WorkingDots />}
            {source?.rows && !source.error && !rows.length && <p className="dim">{t(query ? 'plan.nothing_found' : 'plan.no_issues')}</p>}
            {rows.length > 0 && (
              <div className={styles.list}>
                <VirtualList items={rows} keyOf={({ id }) => id} rowHeight={ROW}>
                  {({ id, label, title }) => <div className={styles.row}><CheckBox on={issues.has(id)} onChange={() => setIssues(flip(issues, id))}><code>{label}</code><span className="cut">{title}</span></CheckBox></div>}
                </VirtualList>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
