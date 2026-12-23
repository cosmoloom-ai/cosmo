import { type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Group, Kind } from '../../../../core/diagrams/kinds'
import type { DiagramInfo, DiagramJob } from '../../../../shared/diagrams'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { Field } from '../../../kit/field'
import { Menu, useContextMenu } from '../../../kit/menu'
import { WorkingDots } from '../../../kit/status'
import { Empty } from '../../../kit/text'
import { t } from '../../../lib/i18n'
import { api, live, useLiveState } from '../../../lib/ipc'
import { useIconPacks } from '../packs'
import { useNewAsked } from './ask_new'
import { Card, CardMenu } from './card'
import styles from './gallery.module.css'
import { NewDialog, type NewOptions } from './new_dialog'

const NONE: readonly DiagramInfo[] = []

/** What a search looks through. */
const wordsOf = (info: DiagramInfo): string => `${info.title} ${info.key} ${info.kind} ${info.kind && t(`dkind.${info.kind}`)}`.toLocaleLowerCase()

/** The groups that have diagrams, in the order of New; what no kind is known of comes last. */
function grouped(list: readonly DiagramInfo[]): { id: string; name: string; list: DiagramInfo[] }[] {
  const groupOf = ({ kind }: DiagramInfo): string => { const known = Kind.fromId(kind); return known ? Kind.group(known) : '' }
  return [...Group.all(), ''].map((id) => ({ id, name: id ? t(Group.key(id as Group)) : t('diagrams.others'), list: list.filter((info) => groupOf(info) === id).sort((a, b) => b.changed - a.changed) })).filter((group) => group.list.length > 0)
}

/** The diagrams of a project, as pictures. */
export function Gallery({ root, head, jobs }: { root: string; head: ReactNode; jobs: readonly DiagramJob[] }) {
  const { value, error } = useLiveState(live.diagrams.list, root)
  const list = value ?? NONE
  const [query, setQuery] = useState('')
  const [making, setMaking] = useState<NewOptions | null>(null)
  const asked = useNewAsked((state) => state.asked)
  useEffect(() => {
    if (!asked) return
    useNewAsked.setState({ asked: false })
    setMaking({})
  }, [asked])
  const [renamed, setRenamed] = useState<string | null>(null)
  const page = useRef<HTMLDivElement>(null)
  const [menu, openMenu] = useContextMenu<DiagramInfo>((info) => <CardMenu root={root} info={info} onRename={setRenamed} />)
  const packs = useIconPacks()
  const groups = useMemo(() => {
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
    return grouped(list.filter((info) => { const text = wordsOf(info); return words.every((word) => text.includes(word)) }))
  }, [list, query])
  const makes = jobs.filter((job) => job.makes && job.state !== 'done')
  const isEmpty = value !== undefined && !list.length && !makes.length

  /** The arrows go to the card in that direction. */
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    const now = (event.target as HTMLElement).closest<HTMLElement>('[data-card]')
    if (!step || !now) return
    const [dx, dy] = step as [number, number]
    const from = now.getBoundingClientRect()
    const next = [...page.current!.querySelectorAll<HTMLElement>('[data-card]')].filter((card) => card !== now).map((card) => ({ card, box: card.getBoundingClientRect() }))
      .filter(({ box }) => (dx ? Math.abs(box.top - from.top) < 8 && (box.left - from.left) * dx > 0 : (box.top - from.top) * dy > 8))
      .sort((a, b) => Math.hypot((a.box.left - from.left) * (dy ? 0.5 : 1), a.box.top - from.top) - Math.hypot((b.box.left - from.left) * (dy ? 0.5 : 1), b.box.top - from.top))[0]
    if (!next) return
    event.preventDefault()
    next.card.focus()
    next.card.scrollIntoView({ block: 'nearest' })
  }
  const onPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData.getData('text')
    if ((event.target as HTMLElement).closest('input, textarea') || !text.trim()) return
    event.preventDefault()
    setMaking({ text })
  }
  const onDrop = async (event: DragEvent): Promise<void> => {
    const [file] = event.dataTransfer.files
    if (!file) return
    event.preventDefault()
    setMaking({ text: await file.text(), file: file.name })
  }
  return (
    <>
      <PageHead controls={
        <>
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('diagrams.more')} />}>{packs.menu}</Menu>
          {!isEmpty && <Button kind="primary" icon="plus" data-testid="diagram-new" onClick={() => setMaking({})}>{t('diagrams.new_short')}</Button>}
        </>
      }>{head}</PageHead>
      <div ref={page} className={styles.page} data-testid="diagram-gallery" onKeyDown={onKeyDown} onPaste={onPaste} onDrop={(event) => void onDrop(event)} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}>
        {list.length > 0 && <div className={styles.top}><Field icon="search" value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} placeholder={t('diagrams.search')} aria-label={t('diagrams.search')} data-testid="diagram-search" /></div>}
        {makes.length > 0 && (
          <section className={styles.group}>
            <h2>{t('diagrams.being_made')}</h2>
            <div className={styles.grid}>{makes.map((job) => <JobCard key={job.id} root={root} job={job} />)}</div>
          </section>
        )}
        {groups.map(({ id, name, list: shown }) => (
          <section key={id} className={styles.group}>
            <h2>{name}</h2>
            <div className={styles.grid}>{shown.map((info) => <Card key={info.key} root={root} info={info} onMenu={openMenu} isRenamed={renamed === info.key} onRename={setRenamed} />)}</div>
          </section>
        ))}
        {(isEmpty || (list.length > 0 && !groups.length)) && (
          <div className={styles.empty}>
            {!isEmpty ? <Empty icon="search" title={t('diagrams.none_found', { query })}><Button onClick={() => setQuery('')}>{t('diagrams.show_all')}</Button></Empty>
              : <Empty icon="shapes" title={t('diagrams.none')} hint={t('diagrams.none_hint')}><Button kind="primary" data-testid="diagram-new" onClick={() => setMaking({})}>{t('diagrams.new')}</Button></Empty>}
          </div>
        )}
        {error && !value && <Empty icon="circle-alert" title={t('diagrams.list_failed')} hint={error.message} />}
      </div>
      {menu}
      {packs.question}
      {making && <NewDialog root={root} options={making} onClose={() => setMaking(null)} />}
    </>
  )
}

/** A diagram an agent is drawing, where it will be. */
function JobCard({ root, job }: { root: string; job: DiagramJob }) {
  const drop = (): void => void api.diagrams.dropJobs(root, [job.id])
  const again = async (): Promise<void> => {
    await api.diagrams.ask(root, { do: 'draw', kinds: [job.kind], subject: job.text })
    drop()
  }
  const isFailed = job.state === 'failed'
  return (
    <div className={styles.job} data-tone={isFailed ? 'err' : undefined} data-testid="diagram-job">
      <div className="row gap8">{!isFailed && <WorkingDots />}<b className="cut">{t(`dkind.${job.kind}`)}</b></div>
      <p data-tip={isFailed ? (job.error ?? undefined) : undefined}>{isFailed ? job.error : job.state === 'queued' ? t('diagrams.item_queued') : job.text || t('diagrams.item_generating')}</p>
      <div className="row gap4">
        {isFailed && <Button small onClick={() => void again()}>{t('diagrams.try_again')}</Button>}
        <Button small kind="ghost" onClick={drop}>{t(isFailed ? 'diagrams.dismiss' : 'diagrams.stop')}</Button>
      </div>
    </div>
  )
}
