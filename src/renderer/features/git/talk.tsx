import { type ReactNode, useMemo, useState } from 'react'
import { create } from 'zustand'
import { REACTIONS } from '../../../core/gh_actions/reactions'
import type { ForgeKey, Said, Talk } from '../../../shared/forge'
import { Button, IconButton } from '../../kit/button'
import { TextArea } from '../../kit/field'
import { Fold } from '../../kit/fold'
import { Icon } from '../../kit/icon'
import { Markdown, type MarkdownHost, MarkdownHostContext } from '../../kit/markdown'
import { Menu, MenuItem } from '../../kit/menu'
import { Person } from '../../kit/status'
import { Tag } from '../../kit/text'
import { useToastLift } from '../../kit/toast_lift'
import { attempt, toast } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { PathName } from '../review/files'
import { VERDICTS } from './forge_parts'
import styles from './git.module.css'

/** What is written and not sent yet stays while the user looks at something else. */
const useDrafts = create<Readonly<Record<string, string>>>(() => ({}))
const setDraft = (id: string, text: string): void => useDrafts.setState({ [id]: text })
/** One such text, by a name of its own. */
export const useDraft = (id: string): [text: string, setText: (text: string) => void] => [useDrafts((drafts) => drafts[id] ?? ''), (text) => setDraft(id, text)]

const HOST: MarkdownHost = { open: (href) => void attempt(() => api.app.openLink(href)) }

interface ConversationProps {
  of: ForgeKey
  author: string
  created: number | null
  body: string
  talk: readonly Talk[]
  /** Gives a thread to an agent. */
  onAsk?: (thread: string) => void
}

/** What was said about a pull request or an issue and what happened to it, oldest first. */
export function Conversation({ of, author, created, body, talk, onAsk }: ConversationProps) {
  return (
    <MarkdownHostContext value={HOST}>
      <div className={styles.talk}>
        <Words author={author} time={created} body={body} />
        {talk.map((item) => <One key={`${item.kind} ${item.id}`} of={of} item={item} onAsk={onAsk} />)}
      </div>
    </MarkdownHostContext>
  )
}

function One({ of, item, onAsk }: { of: ForgeKey; item: Talk } & Pick<ConversationProps, 'onAsk'>) {
  if (item.kind === 'thread') return <Thread of={of} thread={item} onAsk={onAsk} />
  if (item.kind === 'event') return <div className={styles.event}><Icon name="dot" size={14} /><span className="cut" data-tip-when="cut">{eventText(item)}</span><span className={styles.end}>{item.time !== null && ago(item.time)}</span></div>
  if (item.kind === 'review') return <Words author={item.author} time={item.time} body={item.body} verdict={item.verdict} />
  return <Words author={item.author} time={item.time} body={item.body} onReact={item.react === null ? undefined : (content) => void react(of, item.react!, content)} />
}
const react = async (of: ForgeKey, comment: number, content: string): Promise<void> => {
  if (await attempt(async () => (await api.forge.react(of, comment, content), true))) toast({ title: t('pr.reacted'), tone: 'ok' })
}

const EVENTS = new Set(['closed', 'reopened', 'merged', 'labeled', 'unlabeled', 'assigned', 'unassigned', 'renamed', 'cross-referenced', 'committed', 'review_requested', 'ready_for_review', 'convert_to_draft', 'head_ref_deleted'])
/** A happening in the user's language; one Cosmo has no words for in the service's own. */
const eventText = ({ event, actor, detail }: Extract<Talk, { kind: 'event' }>): string =>
  EVENTS.has(event) ? t(`forge.event.${event}`, { actor, detail }) : [actor, event.replace(/[_-]/g, ' '), detail].filter(Boolean).join(' ')

function Words({ author, time, body, verdict, onReact }: Said & { verdict?: Extract<Talk, { kind: 'review' }>['verdict']; onReact?: (content: string) => void }) {
  const said = verdict ? VERDICTS[verdict] : null
  return (
    <article className={styles.said}>
      <header>
        <Person name={author} /><b>{author}</b>{said && <><Icon name={said[0]} size={13} color={said[1]} />{t(said[2])}</>}{time !== null && <span>{ago(time)}</span>}
        {onReact && (
          <Menu align="end" trigger={<IconButton icon="plus" size={22} iconSize={12} tip={t('pr.react')} />}>
            {REACTIONS.map(([content, glyph]) => <MenuItem key={content} onClick={() => onReact(content)}>{glyph}</MenuItem>)}
          </Menu>
        )}
      </header>
      {body.trim() ? <Markdown text={body} /> : !verdict && <span className="dim">{t('forge.no_words')}</span>}
    </article>
  )
}

/** Comments on a line. What is settled is folded. */
function Thread({ of, thread: { id, path, line, resolved, outdated, said }, onAsk }: { of: ForgeKey; thread: Extract<Talk, { kind: 'thread' }> } & Pick<ConversationProps, 'onAsk'>) {
  const [open, setOpen] = useState(!resolved)
  const [answering, setAnswering] = useState(false)
  return (
    <section className={styles.thread}>
      <header>
        <IconButton icon={open ? 'chevron-down' : 'chevron-right'} size={22} iconSize={12} tip={t(open ? 'common.collapse' : 'common.expand')} aria-expanded={open} onClick={() => setOpen(!open)} />
        <span className={styles.path}><PathName path={path} />{line !== null && `:${line}`}</span>
        {resolved && <Tag tone="ok">{t('sc.resolved')}</Tag>}{outdated && <Tag>{t('sc.outdated')}</Tag>}
        <span className="grow" />
        <Button small kind="ghost" onClick={() => void attempt(() => api.forge.resolve(of, id, !resolved))}>{t(resolved ? 'notes.reopen' : 'forge.resolve')}</Button>
      </header>
      <Fold open={open}>
        {said.map((words, i) => <Words key={i} {...words} />)}
        {answering ? <Answer of={of} thread={id} onClose={() => setAnswering(false)} /> : <div className={styles.answer}><Button small kind="ghost" icon="reply" onClick={() => setAnswering(true)}>{t('pr.reply')}</Button>{onAsk && !resolved && <Button small kind="ghost" icon="bot" onClick={() => onAsk(id)}>{t('forge.address_one')}</Button>}</div>}
      </Fold>
    </section>
  )
}

function Answer({ of, thread, onClose }: { of: ForgeKey; thread: string; onClose: () => void }) {
  const { text, setText, busy, send } = useWriting(`${of.cwd} ${thread}`)
  const reply = (): Promise<void> => send(() => api.forge.reply(of, thread, text), onClose)
  return (
    <div className={styles.answer}>
      <TextArea bare autoFocus rows={1} value={text} onChange={setText} placeholder={t('pr.reply_placeholder')} aria-label={t('pr.reply_placeholder')} onEnter={() => void reply()} onEscape={onClose} />
      <Button small disabled={!text.trim() || busy} onClick={() => void reply()}>{t('pr.reply_send')}</Button>
    </div>
  )
}

/** Where one writes at the foot of a page: a comment, with what can be done with it. */
export function WriteBox({ text, setText, children }: { text: string; setText: (text: string) => void; children: ReactNode }) {
  return (
    <div ref={useToastLift<HTMLDivElement>()} className={styles.write}>
      <TextArea bare rows={1} maxRows={10} value={text} onChange={setText} placeholder={t('pr.comment_placeholder')} aria-label={t('pr.comment_placeholder')} />
      <footer>{children}</footer>
    </div>
  )
}

/** Words that are sent somewhere: they stay until they arrived. */
export function useWriting(id: string) {
  const text = useDrafts((drafts) => drafts[id] ?? '')
  const [busy, setBusy] = useState(false)
  return useMemo(() => ({
    text, busy,
    setText: (next: string) => setDraft(id, next),
    async send(work: () => Promise<unknown>, done?: () => void): Promise<void> {
      if (busy) return
      setBusy(true)
      const ok = await attempt(async () => (await work(), true))
      setBusy(false)
      if (!ok) return
      setDraft(id, '')
      done?.()
    }
  }), [id, text, busy])
}
