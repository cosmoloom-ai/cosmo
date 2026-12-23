import { type Ref, useState } from 'react'
import { specOf } from '../../../../core/providers/catalog'
import { Diagram } from '../../../../core/diagrams/model'
import type { DiagramAsk, DiagramJob, DiagramNote } from '../../../../shared/diagrams'
import { flat, type Work } from '../../../../shared/work'
import { Button } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { Menu, MenuItem, MenuLine, MenuTitle } from '../../../kit/menu'
import { AgentGlyph, WorkingDots } from '../../../kit/status'
import { toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo, openOverlay } from '../../../lib/nav'
import { namesOf } from '../editor/actions'
import type { Editor } from '../editor/editor'
import styles from './ask_bar.module.css'

/** Who is asked: an agent in the background, a session by its id, or a new task. */
type Target = 'here' | 'task' | { session: string }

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

/** Asks an agent to change the diagram, or what is selected in it. Notes that no agent has seen go along. */
export function AskBar({ root, editor, doc, focus, notes, field }: AskBarProps) {
  const { key } = editor.ref
  const [text, setText] = useState(drafts.get(`${root} ${key}`) ?? '')
  const [target, setTarget] = useState<Target>('here')
  const [isSending, setIsSending] = useState(false)
  const work = useLive(live.sessions.work, 'all')
  const jobs = (useLive(live.diagrams.jobs, root) ?? []).filter((job) => job.key === key && !job.makes)
  const sessions = flat(work ?? []).filter((one) => one.root === root && one.live)
  const session = typeof target === 'object' ? sessions.find(({ id }) => id === target.session) : undefined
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
      const request = [text.trim(), ...(about.length ? [`Notes on the diagram:\n${about.join('\n')}`] : [])].filter(Boolean).join('\n\n')
      const ask: DiagramAsk = { do: 'change', key: editor.ref.key, request, focus: [...new Set([...focus, ...open.flatMap(({ on }) => on ?? [])])] }
      if (target === 'here') await api.diagrams.ask(root, ask)
      else {
        const brief = await api.diagrams.agentText(root, ask)
        // Whether the task is started is decided there: until then nothing is sent, and what was written stays.
        if (!session) return openOverlay('launcher', { prefill: brief, stay: true })
        await api.sessions.send({ root, id: session.id }, brief, false)
        toast({ title: t('diagrams.sent_to', { name: session.title }), tone: 'ok', actions: [{ label: t('diagrams.show_session'), run: () => goTo({ place: 'task', run: session.id }, root) }] })
      }
      if (open.length) await api.diagrams.notesSent(editor.ref, open.map(({ id }) => id))
      // Unless more was written meanwhile.
      if ((drafts.get(`${root} ${key}`) ?? '') === text) write('')
    } catch (error) {
      toast({ title: t('diagrams.not_sent'), detail: (error as Error).message, tone: 'err' })
    } finally {
      setIsSending(false)
    }
  }
  return (
    <div className={styles.bar}>
      {jobs.map((job) => <Job key={job.id} job={job} root={root} onRetry={() => write(text || job.text)} />)}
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
        <Target target={session ? target : target === 'task' ? 'task' : 'here'} session={session} sessions={sessions} onChange={setTarget} />
        <button type="button" className={styles.send} disabled={!canSend} aria-label={t('ask.send')} data-tip={t('ask.send')} data-testid="diagram-ask-send" onClick={() => void send()}><Icon name="arrow-up" size={16} /></button>
      </div>
    </div>
  )
}

function Target({ target, session, sessions, onChange }: { target: Target; session: Work | undefined; sessions: readonly Work[]; onChange: (target: Target) => void }) {
  return (
    <Menu align="end" side="top" trigger={
      <button type="button" className={styles.to} aria-label={t('diagrams.ask_to')} data-testid="diagram-ask-to">
        {session ? <AgentGlyph agent={session.agent} name={specOf(session.agent).name} size={14} /> : <Icon name={target === 'task' ? 'square-pen' : 'sparkles'} size={14} />}
        <span className="cut">{session?.title ?? t(target === 'task' ? 'diagrams.to_task' : 'diagrams.to_here')}</span>
        <Icon name="chevron-down" size={12} />
      </button>
    }>
      <MenuItem icon="sparkles" checked={target === 'here'} hint={t('diagrams.to_here_hint')} onClick={() => onChange('here')}>{t('diagrams.to_here')}</MenuItem>
      <MenuItem icon="square-pen" checked={target === 'task'} hint={t('diagrams.to_task_hint')} onClick={() => onChange('task')}>{t('diagrams.to_task')}</MenuItem>
      {sessions.length > 0 && <><MenuLine /><MenuTitle>{t('diagrams.to_session')}</MenuTitle></>}
      {sessions.map((one) => <MenuItem key={one.id} lead={<AgentGlyph agent={one.agent} name={specOf(one.agent).name} size={15} />} checked={session?.id === one.id} onClick={() => onChange({ session: one.id })}>{one.title}</MenuItem>)}
    </Menu>
  )
}

/** What an agent does with this diagram in the background. What it did shows on the canvas. */
function Job({ job, root, onRetry }: { job: DiagramJob; root: string; onRetry: () => void }) {
  const drop = (): void => void api.diagrams.dropJobs(root, [job.id])
  if (job.state === 'done') return null
  if (job.state === 'failed') {
    return (
      <div role="alert" className={styles.strip} data-tone="err">
        <Icon name="circle-alert" size={14} />
        <span className="cut" data-tip={job.error ?? undefined} data-tip-when="cut">{job.error}</span>
        <Button kind="ghost" small onClick={() => { onRetry(); drop() }}>{t('diagrams.try_again')}</Button>
        <Button kind="ghost" small onClick={drop}>{t('diagrams.dismiss')}</Button>
      </div>
    )
  }
  return (
    <div role="status" className={styles.strip} data-testid="diagram-job">
      <WorkingDots />
      <span className="cut">{t(job.state === 'queued' ? 'diagrams.waits' : 'diagrams.works', { text: job.text.split('\n')[0]! })}</span>
      <Button kind="ghost" small onClick={drop}>{t('diagrams.stop')}</Button>
    </div>
  )
}
