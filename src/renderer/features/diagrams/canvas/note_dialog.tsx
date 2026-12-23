import { useState } from 'react'
import type { Diagram } from '../../../../core/diagrams/model'
import type { DiagramNote, DiagramRef } from '../../../../shared/diagrams'
import { Button } from '../../../kit/button'
import { Dialog } from '../../../kit/dialog'
import { TextArea } from '../../../kit/field'
import { Muted } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { ago, t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { namesOf } from '../editor/actions'

/** A note for an agent: a new one on a box, a line or the diagram, or one that is there. */
export function NoteDialog({ at, doc, note, on, onClose }: { at: DiagramRef; doc: Diagram; note: DiagramNote | null; on: string | null; onClose: () => void }) {
  const [text, setText] = useState(note?.text ?? '')
  const save = async (next: string): Promise<void> => {
    const saved = await attempt(async () => {
      if (note) await api.diagrams.editNote(at, note.id, next)
      else await api.diagrams.addNote(at, on, next)
      return true
    })
    if (saved) onClose()
  }
  const place = note ? note.on : on
  return (
    <Dialog title={place ? t('diagrams.note_on', { name: namesOf(doc, [place]) }) : t('diagrams.note_on_all')} width={440} keep={text !== (note?.text ?? '')} onClose={onClose} footer={
      <>
        {note && <Button kind="ghost" className="start" icon="trash" onClick={() => void save('')}>{t('common.delete')}</Button>}
        <Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button kind="primary" disabled={!text.trim() || text === note?.text} data-testid="diagram-note-save" onClick={() => void save(text)}>{t(note ? 'common.save' : 'diagrams.add_note')}</Button>
      </>
    }>
      <div className="col gap8">
        <TextArea autoFocus rows={4} value={text} onChange={setText} placeholder={t('diagrams.note_placeholder')} aria-label={t('diagrams.note_placeholder')} data-testid="diagram-note-text" onEnter={() => { if (text.trim()) void save(text) }} />
        <Muted>{note?.sent ? t('diagrams.note_sent', { when: ago(note.sent) }) : t('diagrams.note_explained')}</Muted>
      </div>
    </Dialog>
  )
}
