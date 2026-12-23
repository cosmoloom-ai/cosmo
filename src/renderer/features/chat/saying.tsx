import { type ReactNode, useMemo, useState } from 'react'
import type { SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Markdown } from '../../kit/markdown'
import { t, useLocale } from '../../lib/i18n'
import type { Acts } from './acts'
import type { Block, Entry } from './blocks'
import styles from './chat.module.css'
import { replyTo } from './drafts'
import { SentPages } from './cards'
import { saidOf } from './said'
import { SentFiles, SentNotes } from './sent'

/** A message of the user longer than this folds. */
const LONG = { lines: 12, letters: 1200 }

interface SayingProps {
  session: SessionKey
  block: Exclude<Block, { kind: 'steps' | 'edited' }>
  open: boolean
  toggle: (key: string) => void
  acts: Acts
}

/** One thing somebody said. */
export function Saying({ session, block, open, toggle, acts }: SayingProps) {
  useLocale()
  const more = <button type="button" className={styles.more} onClick={() => toggle(block.key)}>{t(open ? 'chat.show_less' : 'chat.show_more')}</button>
  switch (block.kind) {
    case 'user': return <Mine session={session} entry={block.entry} open={open} more={more} acts={acts} />
    case 'text': {
      const { seq, item: { text } } = block.entry
      return (
        <div className={styles.text}>
          <Markdown text={text} />
          <Actions session={session} text={text} canReply={acts.canReply}>{acts.onFork && <IconButton icon="git-fork" size={26} iconSize={13} tip={t('chat.fork_here')} onClick={() => acts.onFork!(seq)} />}</Actions>
        </div>
      )
    }
    case 'message': {
      const { from, text } = block.entry.item
      return (
        <div className={styles.letter}>
          <header><Icon name="message-square" size={13} />{from}</header>
          <div data-folded={!open || undefined}><Markdown text={text} /></div>
          {text.split('\n').length > 4 && more}
        </div>
      )
    }
    case 'ask': {
      const { text, reply, state, approval, command } = block.entry.item
      return (
        <div className={styles.asked}>
          <Markdown text={text} />
          {command && !text.includes(command) && <code>{command}</code>}
          <p data-state={state}><Icon name={state === 'denied' ? 'x' : state === 'expired' ? 'clock' : 'check'} size={14} />{approval || !reply ? t(`chat.${state === 'allowed' ? 'approved' : state}`) : reply}</p>
        </div>
      )
    }
    case 'error': return <div className={styles.error} role="alert"><Icon name="circle-x" size={14} /><pre>{block.entry.item.text}</pre></div>
    case 'done': {
      const { ok, summary } = block.entry.item
      return <div className={styles.done} data-ok={ok}><Icon name={ok ? 'circle-check' : 'circle-x'} size={14} /><Markdown text={summary || t(ok ? 'work.finished' : 'work.failed')} /></div>
    }
  }
}

/** What the user said: their words, and what these are about. */
function Mine({ session, entry, open, more, acts }: { session: SessionKey; entry: Entry<'user_message'>; open: boolean; more: ReactNode; acts: Acts }) {
  const message = entry.item.text
  const { reply, text, notes, files, pages } = useMemo(() => saidOf(message), [message])
  const long = text.split('\n').length > LONG.lines || text.length > LONG.letters
  return (
    <div className={styles.mine}>
      {files.length > 0 && <SentFiles session={session} files={files} />}
      {(reply || text || pages || notes.length > 0) && (
        <div className={styles.bubble}>
          {reply && <blockquote>{reply}</blockquote>}
          {text && <div data-folded={(long && !open) || undefined}>{text}</div>}
          {notes.length > 0 && <SentNotes notes={notes} />}
          {pages && <SentPages pages={pages} />}
        </div>
      )}
      {long && more}
      {entry.delivery === 'unconfirmed' && (
        <p className={styles.lost}>
          <Icon name="circle-alert" size={13} />{t('chat.not_confirmed')}
          {acts.onSendAgain && <button type="button" onClick={() => acts.onSendAgain!(entry.seq)}>{t('chat.send_again')}</button>}
        </p>
      )}
      <Actions session={session} text={message}>{acts.onRewind && <IconButton icon="undo-2" size={26} iconSize={13} tip={t('chat.rewind_here')} onClick={() => acts.onRewind!(entry.seq)} />}</Actions>
    </div>
  )
}

function Actions({ session, text, canReply, children }: { session: SessionKey; text: string; canReply?: boolean; children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className={styles.actions}>
      <IconButton icon={copied ? 'check' : 'copy'} size={26} iconSize={13} tip={t(copied ? 'chat.copied' : 'chat.copy_message')} onClick={copy} />
      {canReply && <IconButton icon="reply" size={26} iconSize={13} tip={t('chat.reply_to_message')} onClick={() => replyTo(session, text)} />}
      {children}
    </div>
  )
}
