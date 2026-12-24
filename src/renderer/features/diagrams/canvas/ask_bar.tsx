import { type Ref, useState } from 'react'
import type { Diagram } from '../../../../core/diagrams/model'
import type { DiagramNote } from '../../../../shared/diagrams'
import { Icon } from '../../../kit/icon'
import { toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { ChatPicker, tellSent, useChat } from '../../design/chat'
import { namesOf } from '../editor/actions'
import type { Editor } from '../editor/editor'
import styles from './ask_bar.module.css'

/** What was written about each diagram and not sent: leaving the page keeps it. */
const drafts = new Map<string, string>()

interface AskBarProps {
  root: string
  editor: Editor
  doc: Diagram
  focus: readonly string[]
  notes: readonly DiagramNote[]
  field: Ref<HTMLTextAreaElement>
}

/** Asks an agent in a chat to change the diagram, or what is selected in it. Notes that no agent has seen go along. The change shows here. */
export function AskBar({ root, editor, doc, focus, notes, field }: AskBarProps) {
  const { key } = editor.ref
  const [text, setText] = useState(drafts.get(`${root} ${key}`) ?? '')
  const [isSending, setIsSending] = useState(false)
  const chat = useChat(root)
  const open = notes.filter(({ sent }) => sent === null)
  const canSend = !isSending && (text.trim() !== '' || open.length > 0)

  const write = (next: string): void => {
    setText(next)
    if (next) drafts.set(`${root} ${key}`, next)
    else drafts.delete(`${root} ${key}`)
  }
  const send = async (): Promise<void> => {
    if (!canSend) return
    setIsSending(true)
    try {
      // The agent works on what is seen here.
      await editor.flush()
      const about = open.map((note) => (note.on ? `- ${namesOf(doc, [note.on])} (\`${note.on}\`): ${note.text}` : `- ${note.text}`))
      const request = [text.trim(), ...(about.length ? [`${t('design.notes_on_it')}\n${about.join('\n')}`] : [])].filter(Boolean).join('\n\n')
      const words = await api.diagrams.changeText(editor.ref, request, [...new Set([...focus, ...open.flatMap(({ on }) => on ?? [])])])
      const title = chat.to?.title ?? (text.trim() || doc.title)
      const id = await chat.send(words, title)
      tellSent(root, id, title)
      if (open.length) await api.diagrams.notesSent(editor.ref, open.map((note) => note.id))
      // Unless more was written meanwhile.
      if ((drafts.get(`${root} ${key}`) ?? '') === text) write('')
    } catch (error) {
      toast({ title: t('design.not_sent'), detail: (error as Error).message, tone: 'err' })
    } finally {
      setIsSending(false)
    }
  }
  return (
    <div className={styles.bar}>
      <div className={styles.box}>
        {focus.length > 0 && <span className={`${styles.focus} cut`} data-tip={namesOf(doc, focus)} data-tip-when={focus.length > 2 ? undefined : 'cut'}>{focus.length > 2 ? t('diagrams.selected_n', { n: focus.length }) : namesOf(doc, focus)}</span>}
        <textarea
          ref={field} rows={1} className={styles.text} value={text} data-testid="diagram-ask" aria-label={t('diagrams.ask_placeholder')}
          placeholder={open.length && !text ? t('diagrams.ask_notes', { n: open.length }) : t(focus.length ? 'diagrams.ask_selection' : 'diagrams.ask_short')}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void send()
            } else if (event.key === 'Escape') event.currentTarget.blur()
          }}
        />
        <ChatPicker chat={chat} />
        <button type="button" className={styles.send} disabled={!canSend} aria-label={t('design.send')} data-tip={t('design.send')} data-testid="diagram-ask-send" onClick={() => void send()}><Icon name="arrow-up" size={16} /></button>
      </div>
    </div>
  )
}
