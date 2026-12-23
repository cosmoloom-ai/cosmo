import { type KeyboardEvent, lazy, Suspense, useDeferredValue, useRef, useState } from 'react'
import type { NoteInfo, NotesOf } from '../../../../shared/notes'
import { flat } from '../../../../shared/work'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { cx } from '../../../kit/cx'
import { Dialog } from '../../../kit/dialog'
import { Field } from '../../../kit/field'
import { VirtualList } from '../../../kit/list'
import { Menu, MenuItem, MenuLine, MenuTitle } from '../../../kit/menu'
import { AgentGlyph } from '../../../kit/status'
import { Empty } from '../../../kit/text'
import { attempt, toast } from '../../../kit/toasts'
import { useCommand } from '../../../lib/commands'
import { ago, t } from '../../../lib/i18n'
import { api, live, RemoteError, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { addToDraft } from '../../chat/drafts'
import { openWork, useMinutes, useWork } from '../../work/work'
import { askAgent } from '../ask'
import { confirm } from '../../../kit/confirm'
import { takeKeys } from '../list_keys'
import type { ViewProps } from '../plan'
import shared from '../plan.module.css'
import styles from './notes.module.css'

const FileView = lazy(() => import('../../code/file_view').then(({ FileView: View }) => ({ default: View })))
const ROW = 54

/** The memory the agents share (`memory`), or the user's own notes: a list, and the chosen one in the editor. */
export function Notes({ root, item, head, of }: ViewProps & { of: NotesOf }) {
  const notes = useLive(live.notes.list, { root, of })
  const [query, setQuery] = useState('')
  const [asking, setAsking] = useState<'new' | 'rename' | null>(null)
  /** The note that opens in its text, to write on from this line. */
  const [writing, setWriting] = useState<{ name: string; line: number } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const wanted = useDeferredValue(query.trim().toLocaleLowerCase())
  const show = (name: string | undefined): void => goTo({ place: 'plan', view: of, item: name })
  const note = notes?.find(({ name }) => name === item) ?? notes?.[0]
  useMinutes()
  useCommand('view.find', () => search.current?.focus())
  const shown = (notes ?? []).filter(({ name, summary }) => `${name} ${summary}`.toLocaleLowerCase().includes(wanted))
  const at = shown.findIndex(({ name }) => name === note?.name)

  const remove = async (target: NoteInfo): Promise<void> => {
    const next = shown[shown.indexOf(target) + 1] ?? shown[shown.indexOf(target) - 1]
    try {
      const { undo } = await api.files.remove(root, target.path)
      show(next?.name)
      toast({ title: t('memory.deleted', { name: target.name }), actions: undo === null ? [] : [{ label: t('common.undo'), run: () => void attempt(() => api.files.undo(undo)).then(() => show(target.name)) }] })
    } catch (error) {
      if (!(error instanceof RemoteError)) throw error
      confirm({ title: t('memory.no_trash', { name: target.name }), text: error.message, action: t('common.delete'), danger: true, run: async () => { await api.files.removeForGood(root, target.path); show(next?.name) } })
    }
  }
  const byKey = (event: KeyboardEvent<HTMLElement>): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step) {
      event.preventDefault()
      takeKeys(event)
      const next = shown[at + step]
      if (next) show(next.name)
    } else if (event.key === 'Enter' && note && (event.target === event.currentTarget || (event.target as Element).ariaCurrent)) {
      event.preventDefault()
      setWriting({ name: note.name, line: 1 })
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && note && (event.target as Element).tagName !== 'INPUT') {
      event.preventDefault()
      if (!event.repeat) void remove(note)
    }
  }
  const link = (): void => void attempt(async () => {
    await api.manifest.link(root)
    toast({ title: t('memory.linked'), tone: 'ok' })
  })
  return (
    <>
      <PageHead controls={
        <>
          {note && <SendMenu root={root} note={note} />}
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}>
            {note && note.name !== 'README' && <MenuItem icon="pencil" onClick={() => setAsking('rename')}>{t('work.rename')}</MenuItem>}
            {note && <MenuItem icon="file-pen" onClick={() => goTo({ place: 'code', file: note.path })}>{t('memory.open_in_code')}</MenuItem>}
            {of === 'memory' && <MenuItem icon="link" hint={t('memory.link_hint')} onClick={link}>{t('memory.link_agents')}</MenuItem>}
            {note && note.name !== 'README' && <><MenuLine /><MenuItem icon="trash" danger onClick={() => void remove(note)}>{t('common.delete')}</MenuItem></>}
          </Menu>
          <Button small icon="plus" onClick={() => setAsking('new')}>{t('memory.new')}</Button>
        </>
      }>{head}</PageHead>
      {notes?.length === 0 && (
        <div className={shared.empty}>
          <Empty icon={of === 'memory' ? 'brain-circuit' : 'notebook-pen'} title={t(of === 'memory' ? 'memory.empty' : 'jot.none')} hint={t(of === 'memory' ? 'memory.empty_hint' : 'jot.none_hint')}>
            <div className={shared.start}><Button kind="primary" onClick={() => setAsking('new')}>{t('memory.first')}</Button>{of === 'memory' && <Button kind="ghost" onClick={() => askAgent(t('memory.ask_prefill'))}>{t('memory.ask')}</Button>}</div>
          </Empty>
        </div>
      )}
      {note && (
        <div className={shared.split}>
          <nav className={cx(styles.list, shared.keys)} tabIndex={-1} aria-label={t(`plan.view.${of}`)} onKeyDown={byKey} onClick={takeKeys}>
            {notes!.length > 6 && <Field ref={search} bare small icon="search" value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} placeholder={t('plan.search')} aria-label={t('plan.search')} />}
            <div className={styles.rows}>
              <VirtualList items={shown} keyOf={({ name }) => name} rowHeight={ROW} active={at}>
                {(one) => (
                  <button type="button" className={styles.note} aria-current={one === note ? 'page' : undefined} onClick={() => show(one.name)}>
                    <span><b className="cut">{one.name}</b><small>{ago(one.modified)}</small></span><span className="cut">{one.summary || t('memory.nothing_yet')}</span>
                  </button>
                )}
              </VirtualList>
              {!shown.length && <p className={shared.hint}>{t('plan.nothing_found')}</p>}
            </div>
          </nav>
          <div className={styles.editor}><Suspense><FileView key={note.path} root={root} file={note.path} line={writing?.name === note.name ? writing.line : null} again={writing} focus={writing?.name === note.name} /></Suspense></div>
        </div>
      )}
      {asking && (
        <NameDialog
          title={t(asking === 'new' ? 'memory.new' : 'work.rename_title')} value={asking === 'rename' && note ? note.name : ''} onClose={() => setAsking(null)}
          onSave={async (title) => {
            if (asking === 'new') {
              const name = await api.notes.create(root, of, title)
              // Under its title.
              setWriting({ name, line: 3 })
              show(name)
            } else if (note) {
              const name = await api.notes.nameFor(root, of, note.name, title)
              if (name !== note.name) await api.files.rename(root, note.path, `${name}.md`)
              show(name)
            }
          }}
        />
      )}
    </>
  )
}

/** Hands a note to an agent: one that runs gets it into its message box, or it becomes a new task. */
function SendMenu({ root, note }: { root: string; note: NoteInfo }) {
  const work = flat(useWork() ?? []).filter((one) => one.root === root && one.live)
  const words = t('jot.see', { path: note.path })
  return (
    <Menu align="end" trigger={<Button small kind="ghost" icon="send">{t('jot.send')}</Button>}>
      <MenuItem icon="square-pen" onClick={() => askAgent(words)}>{t('jot.new_task')}</MenuItem>
      {work.length > 0 && <MenuTitle>{t('jot.running')}</MenuTitle>}
      {work.slice(0, 20).map((one) => <MenuItem key={one.id} lead={<AgentGlyph agent={one.agent} size={15} />} onClick={() => { addToDraft({ root, id: one.id }, words); openWork(one) }}>{one.title}</MenuItem>)}
    </Menu>
  )
}

/** Stays open, with the reason, when the name is taken. */
function NameDialog({ title, value, onSave, onClose }: { title: string; value: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const save = async (): Promise<void> => {
    if (!name.trim()) return
    try {
      await onSave(name.trim())
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <Dialog title={title} width={420} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!name.trim()} onClick={() => void save()}>{t(value ? 'common.save' : 'memory.create')}</Button></>}>
      <div className="col gap6">
        <Field autoFocus value={name} onChange={(next) => { setName(next); setError(null) }} onEnter={() => void save()} invalid={error !== null} placeholder={t('memory.topic')} aria-label={t('memory.topic')} onFocus={(event) => event.target.select()} />
        {error && <p role="alert" className={styles.error}>{error}</p>}
      </div>
    </Dialog>
  )
}
