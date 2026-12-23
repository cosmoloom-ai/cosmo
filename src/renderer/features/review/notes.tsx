import { useState } from 'react'
import type { Note } from '../../../core/review_notes'
import type { Checkout } from '../../../shared/review'
import { Button, IconButton } from '../../kit/button'
import { TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { currentPage, goTo } from '../../lib/nav'
import type { BlockTool, Pick } from '../diff/diff_view'
import { useWork } from '../work/work'
import { workIn } from '../worktrees/work_in'
import styles from './review.module.css'

interface NoteBoxProps {
  at: Checkout
  run: string | null
  path: string
  pick: Pick
  /** What else can be done with the picked lines. */
  tools: readonly BlockTool[]
  done: () => void
}

const lineName = ({ start, line }: { start: number | null; line: number }): string => (start === null || start === line ? t('review.line', { n: line }) : t('review.lines', { from: start, to: line }))

/** Opens under picked lines: words for the agent, kept with the others or sent at once. */
export function NoteBox({ at, run, path, pick, tools, done }: NoteBoxProps) {
  const [body, setBody] = useState('')
  const text = body.trim()
  const add = async (send: boolean): Promise<void> => {
    if (!text) return
    const made = await attempt(() => api.review.addNote(at, { path, start: pick.start, line: pick.line, anchor: pick.anchor, body: text }))
    if (!made) return
    done()
    if (send) await sendNotes(at, run)
  }
  return (
    <div className={styles.write}>
      <TextArea
        autoFocus bare rows={2} maxRows={10} value={body} onChange={setBody} onEscape={done} placeholder={t('review.note_on', { place: lineName(pick) })} aria-label={t('notes.add')}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return
          event.preventDefault()
          void add(event.shiftKey)
        }}
      />
      <footer>
        {pick.changed && tools.map(({ label, icon, run: act }) => <Button key={label} kind="ghost" small icon={icon} onClick={() => (act(pick.changed!), done())}>{label}</Button>)}
        <span className="grow" />
        <Button kind="ghost" small onClick={() => void add(true)} disabled={!text}>{t('review.ask_now')}</Button>
        <Button kind="primary" small onClick={() => void add(false)} disabled={!text}>{t('notes.add')}</Button>
      </footer>
    </div>
  )
}

/** A note under its line. */
export function NoteCard({ at, note }: { at: Checkout; note: Note }) {
  const { id, body, resolved, sent_at } = note
  const state = resolved ? t('conflict.resolved') : sent_at === null ? null : t('review.note_sent')
  return (
    <div className={styles.note} data-done={resolved || undefined}>
      <p>{body}</p>
      <footer>
        <span>{[lineName(note), state].filter(Boolean).join(' · ')}</span>
        <span className="grow" />
        <IconButton icon={resolved ? 'rotate-ccw' : 'check'} size={22} iconSize={12} tip={t(resolved ? 'notes.reopen' : 'notes.resolve')} onClick={() => void attempt(() => api.review.setNoteResolved(at, id, !resolved))} />
        <IconButton icon="trash" size={22} iconSize={12} tip={t('notes.remove')} onClick={() => void attempt(() => api.review.removeNote(at, id))} />
      </footer>
    </div>
  )
}

/** Says that a session has something to do now, and leads there; the one whose chat is on screen shows it itself. */
export function tellSent(title: string, to: string | undefined, at: Checkout, run: string | null): void {
  const page = currentPage()
  if (!to || (to === run && page.place === 'task' && page.run === run)) return
  toast({ title, tone: 'ok', actions: [{ label: t('common.open'), run: () => goTo({ place: 'task', run: to }, at.root) }] })
}

/** Hands the open notes to the agent, or to `to`: another session, or a new one. */
async function sendNotes(at: Checkout, run: string | null, to?: { session: string } | 'new'): Promise<void> {
  tellSent(t('review.notes_sent'), await attempt(() => api.review.sendNotes(at, typeof to === 'object' ? to.session : run, to === 'new')), at, run)
}

/** Who gets the notes, where it should not be the one who works there. */
function SendNotesTo({ at, run }: { at: Checkout; run: string | null }) {
  const there = workIn(useWork() ?? [], at.root, at.cwd).filter(({ id, live }) => live && id !== run)
  return (
    <SubMenu icon="send" label={t('notes.send_to')}>
      {there.map(({ id, title, agent }) => <MenuItem key={id} lead={<AgentGlyph agent={agent} size={16} />} onClick={() => void sendNotes(at, run, { session: id })}>{title}</MenuItem>)}
      <MenuItem icon="plus" onClick={() => void sendNotes(at, run, 'new')}>{t('notes.new_agent')}</MenuItem>
    </SubMenu>
  )
}

/** The notes that wait to go to the agent, or for its answer. */
export function NotesBar({ at, run, notes, show }: { at: Checkout; run: string | null; notes: readonly Note[]; show: (note: Note) => void }) {
  if (notes.length === 0) return null
  const open = notes.filter(({ resolved }) => !resolved)
  const fresh = open.filter(({ sent_at }) => sent_at === null)
  const says = open.length === 0 ? t('review.notes_done') : fresh.length > 0 ? t('review.notes_open', { n: fresh.length }) : t('review.notes_with_agent', { n: open.length })
  return (
    <div className={styles.bar}>
      <Icon name="message-square" size={13} />
      <span className="cut grow">{says}</span>
      <Menu align="end" side="top" trigger={<IconButton icon="ellipsis" size={26} tip={t('notes.title', { n: notes.length })} />}>
        {notes.map((note) => <MenuItem key={note.id} icon={note.resolved ? 'check' : 'message-square'} hint={`${note.path}:${note.line}`} onClick={() => show(note)}>{note.body.split('\n', 1)[0]}</MenuItem>)}
        <MenuLine />
        {notes.length > open.length && <MenuItem icon="trash" onClick={() => void attempt(() => api.review.clearNotes(at))}>{t('notes.clear_resolved', { n: notes.length - open.length })}</MenuItem>}
        {open.length > 0 && fresh.length === 0 && <MenuItem icon="send" onClick={() => void sendNotes(at, run)}>{t('review.send_again')}</MenuItem>}
        {open.length > 0 && <SendNotesTo at={at} run={run} />}
      </Menu>
      {fresh.length > 0 && <Button small onClick={() => void sendNotes(at, run)}>{t('review.send_notes', { n: open.length })}</Button>}
    </div>
  )
}
