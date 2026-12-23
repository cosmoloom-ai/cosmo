import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RunInfo } from '../../../core/orchestrator'
import { specOf } from '../../../core/providers/catalog'
import { wordsOf } from '../../../core/session/composer_text'
import type { ChatEntry } from '../../../core/session/types'
import type { ChatState, SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { useToastLift } from '../../kit/toast_lift'
import { attempt, toast } from '../../kit/toasts'
import { runCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { permissionsFor } from '../agents/agents'
import { VoiceButton } from '../voice/voice_button'
import { Attachments, useAttach } from './attachments'
import { Cards } from './cards'
import styles from './composer.module.css'
import { ContextRing } from './context_ring'
import { addFiles, putBack, setDraft, takeDraft, useDraft } from './drafts'
import { messageOf } from './message'
import { type Editing, Queue } from './queue'
import { draftFrom } from './said'
import { SessionChoice } from './session_choice'
import { useSuggestions } from './suggest'

interface ComposerProps {
  session: SessionKey
  run: RunInfo
  chat: ChatState
  /** A message left the box. */
  onSent: () => void
  /** The agent asks something: what stands above the box. */
  children?: ReactNode
}

/** Where the user writes to an agent, with all that belongs to the next message: files, the queue, the model, what it may do. */
export function Composer({ session, run, chat, onSent, children }: ComposerProps) {
  const draft = useDraft(session)
  const [cursor, setCursor] = useState(0)
  const [editing, setEditing] = useState<Editing | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const foot = useToastLift<HTMLDivElement>()
  const place = useRef<number | null>(null)
  const name = specOf(run.agent).name
  const working = run.state === 'working' || run.state === 'waiting' || run.state === 'waiting_on_agent'
  const text = editing?.text ?? draft.text
  /** The agent is in a turn that can be ended, and there is nothing to send: the button ends it. */
  const canStop = run.can.interrupt && !editing && !draft.text.trim() && draft.files.length + draft.cards.length === 0 && (run.state === 'working' || run.state === 'waiting_on_agent')
  const canSend = editing ? Boolean(text.trim()) : Boolean(text.trim() || draft.files.length + draft.cards.length)

  const write = (next: string, at: number | null = null): void => {
    if (editing) setEditing({ ...editing, text: next })
    else setDraft(session, { text: next })
    if (at !== null) {
      place.current = at
      setCursor(at)
    }
  }
  // The cursor goes where a taken suggestion ends, once the box holds the new text.
  useLayoutEffect(() => {
    if (place.current === null) return
    box.current?.setSelectionRange(place.current, place.current)
    place.current = null
  })
  useEffect(() => box.current?.focus(), [session.id])

  const send = async (steer: boolean): Promise<void> => {
    if (!canSend) return
    if (editing) return saveEdit(editing)
    recall.current = null
    const taken = takeDraft(session)
    onSent()
    try {
      const other = await api.chat.say(session, messageOf(taken.text, taken.files, taken.reply, taken.cards), steer)
      if (other) goTo({ place: 'task', run: other }, session.root)
    } catch (error) {
      putBack(session, taken)
      toast({ title: t('chat.send_failed'), detail: (error as Error).message, tone: 'err' })
    }
  }
  const stop = (): void => void attempt(() => api.sessions.interrupt(session))
  const saveEdit = async ({ id, text: edited }: Editing): Promise<void> => {
    setEditing(null)
    const kept = await attempt(() => api.sessions.editQueued(session, id, edited.trim()))
    if (kept) return
    // It went to the agent meanwhile.
    putBack(session, draftFrom(edited))
    if (kept === false) toast({ title: t('chat.queued_edit_sent') })
  }

  const recall = useRecall(chat.entries)
  const suggestions = useSuggestions(session, text, cursor, write)
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || suggestions.onKey(event)) return
    const mod = event.metaKey || event.ctrlKey
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      // With nothing written, the first message that waits goes in now. Not while the key is held: that press sent something.
      if (mod && !event.repeat && !canSend && !editing && run.can.steer && chat.queued_ids.length > 0) void attempt(() => api.sessions.steerQueued(session, chat.queued_ids[0]!))
      else void send(mod)
    }
    else if (event.key === 'Tab' && event.shiftKey) {
      const modes = permissionsFor(false)
      void attempt(() => api.sessions.setAccess(session, modes[(modes.indexOf(run.permission) + 1) % modes.length]!))
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !editing) {
      const said = recall.step(event.key === 'ArrowUp' ? 1 : -1, text)
      if (said === null) return
      write(said, said.length)
    } else if (event.key === 'Escape' && (editing || draft.reply)) {
      if (editing) setEditing(null)
      else setDraft(session, { reply: null })
    } else if (event.key === 'Escape' && canStop) stop()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const { choose, onPaste, drop } = useAttach(session, (paths) => addFiles(session, paths))

  return (
    <div className={styles.dock}>
      <div ref={foot} className={styles.column}>
        {chat.queued.length > 0 && <Queue session={session} chat={chat} agent={name} editing={editing?.id ?? null} onEdit={setEditing} canSteer={run.can.steer} isLimited={run.limited} />}
        {children}
        <div className={styles.box} data-tour="composer" {...drop}>
          {suggestions.list}
          {editing && <Strip icon="pencil" title={t('chat.editing_queued')} hint={t('chat.editing_hint')} onClose={() => setEditing(null)} />}
          {!editing && SIDE.test(draft.text) && <Strip icon="git-fork" title={t('chat.side_chat')} hint={t('chat.side_hint')} onClose={() => setDraft(session, { text: draft.text.replace(SIDE, '') })} />}
          {!editing && draft.reply !== null && <Strip icon="reply" title={t('chat.replying')} hint={wordsOf(draft.reply)} onOpen={() => runCommand('chat.show', draft.reply)} onClose={() => setDraft(session, { reply: null })} />}
          {!editing && draft.files.length > 0 && <Attachments session={session} files={draft.files} onChange={(files) => setDraft(session, { files })} />}
          {!editing && draft.cards.length > 0 && <Cards session={session} cards={draft.cards} onChange={(cards) => setDraft(session, { cards })} />}
          <textarea
            ref={box} data-message-box className={styles.text} value={text} rows={1} aria-label={t('chat.message_to', { agent: name })} placeholder={t(working ? 'chat.reply_working' : run.ended && !run.resumable ? 'chat.reply_anew' : 'chat.reply_to', { agent: name })}
            onChange={(event) => write(event.target.value)} onSelect={(event) => setCursor(event.currentTarget.selectionEnd)} onKeyDown={onKeyDown} onPaste={onPaste}
          />
          <div className={styles.tools}>
            <IconButton icon="plus" tip={t('chat.attach')} onClick={choose} />
            <SessionChoice session={session} run={run} />
            <span className="grow" />
            {chat.usage && <ContextRing session={session} usage={chat.usage} />}
            <VoiceButton field={box} />
            {canStop ? <button type="button" className={styles.send} data-stop aria-label={t('chat.interrupt')} data-tip={`${t('chat.interrupt')} · Esc`} onClick={stop}><Icon name="square" size={12} /></button> : <button type="button" className={styles.send} disabled={!canSend} aria-label={t(editing ? 'common.save' : 'ask.send')} data-tip={t(editing ? 'common.save' : working ? 'chat.send_queues' : 'ask.send')} onClick={(event) => void send(event.metaKey || event.ctrlKey)}>
              <Icon name={editing ? 'check' : 'arrow-up'} size={16} />
            </button>}
          </div>
        </div>
      </div>
    </div>
  )
}

/** A question asked beside the chat. */
const SIDE = /^\s*\/(?:btw|side) /

/** What the box is about when it is not a new message. */
const Strip = ({ icon, title, hint, onOpen, onClose }: { icon: 'pencil' | 'reply' | 'git-fork'; title: string; hint: string; onOpen?: () => void; onClose: () => void }) => (
  <div ref={useLeave<HTMLDivElement>()} className={styles.strip}><Icon name={icon} size={13} /><b>{title}</b>{onOpen ? <button type="button" className="cut" data-tip={t('chat.show_message')} onClick={onOpen}>{hint}</button> : <span className="cut">{hint}</span>}<IconButton icon="x" size={22} tip={t('common.cancel')} onClick={onClose} /></div>
)

/** The arrows go through what was sent before, as in a shell: from an empty box, and on while what they brought is unchanged. */
function useRecall(entries: readonly ChatEntry[]) {
  const said = useMemo(() => entries.flatMap(({ item }) => (item.type === 'user_message' ? [item.text] : [])).reverse(), [entries])
  const at = useRef<number | null>(null)
  return {
    set current(to: null) {
      at.current = to
    },
    step(by: 1 | -1, text: string): string | null {
      const now = at.current
      if (now === null ? text !== '' || by < 0 : text !== said[now]) return null
      const next = (now ?? -1) + by
      if (next >= said.length) return null
      at.current = next < 0 ? null : next
      return said[next] ?? ''
    }
  }
}
