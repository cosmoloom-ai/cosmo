import { useState } from 'react'
import type { ForgeKey, IssueChange, IssuePage } from '../../../shared/forge'
import { Button, IconButton } from '../../kit/button'
import { Confirm, Dialog } from '../../kit/dialog'
import { Field, Labelled, TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, Select } from '../../kit/menu'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api, live, useLiveState } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { Waiting } from './forge_parts'
import { type Asked, ForgeProblem } from './forge_problem'
import styles from './git.module.css'
import { Back } from './panes'
import { startWork } from './start_work'
import { Conversation, useWriting, WriteBox } from './talk'

export const StateIcon = ({ open, says, size = 14 }: { open: boolean; says?: string; size?: number }) => (
  <span role="img" aria-label={says || t(open ? 'forge.open' : 'git.closed')} className="fixed row"><Icon name={open ? 'circle-dot' : 'circle-check'} size={size} color={open ? 'var(--done)' : 'var(--t-violet)'} /></span>
)

/** An issue with what is said about it, and what can be done with it. */
export function IssueView({ of, at, onClose }: { of: ForgeKey; at: Asked; onClose: () => void }) {
  const { value: issue, error } = useLiveState(live.forge.issue, of)
  const [asked, setAsked] = useState<'close' | 'edit' | null>(null)
  const { text, setText, busy, send } = useWriting(`${of.cwd} issue ${of.id}`)
  if (error && !issue) return <><div className={styles.head}><Back onClick={onClose} /><span className="grow" /><IconButton icon="x" tip={t('common.close')} onClick={onClose} /></div><ForgeProblem root={of.root} error={error} at={at} /></>
  if (!issue) return <Waiting />
  const { name, title, open, status, type, labels, author, updated, url, body, created, talk, can, work, warning } = issue
  const canSetOpen = can.includes('setOpen')
  const makeTree = (): void => openOverlay('worktree', { create: { name: work.name, issue: { ...work, url } } })
  const copyBranch = async (): Promise<void> => {
    await navigator.clipboard.writeText(work.branch)
    toast({ title: t('chat.copied'), detail: work.branch, tone: 'ok' })
  }
  return (
    <>
      <header className={styles.head}>
        <Back onClick={onClose} />
        <div style={{ minWidth: 0 }}>
          <h2>{title}</h2>
          <div className={styles.facts}>
            <StateIcon open={open} says={status} size={13} />{!can.includes('update') && (status || t(open ? 'forge.open' : 'git.closed'))}<span>{name}</span>{type && <span>{type}</span>}{issue.group && <span>{issue.group}</span>}<span>{author}</span>{updated !== null && <span>{ago(updated)}</span>}
            {labels.map((label) => <span key={label} className={styles.label}>{label}</span>)}
          </div>
        </div>
        <div className={styles.actions}>
          {open && <Button kind="primary" onClick={() => void startWork(of, 'issue', name)}>{t('git.start_task')}</Button>}
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
            {open && <MenuItem icon="folder-git-2" onClick={makeTree}>{t('int.create_worktree')}</MenuItem>}
            <MenuItem icon="copy" onClick={() => void copyBranch()}>{t('int.copy_branch')}</MenuItem>
            {can.includes('edit') && <MenuItem icon="pencil" onClick={() => setAsked('edit')}>{t('issue.edit')}</MenuItem>}
            <MenuItem icon="external-link" onClick={() => void attempt(() => api.app.openLink(url))}>{t('git.open_browser')}</MenuItem>
            <MenuItem icon="link" onClick={() => void navigator.clipboard.writeText(url)}>{t('pr.copy_link')}</MenuItem>
            {canSetOpen && <MenuLine />}
            {canSetOpen && (open ? <MenuItem icon="circle-check" onClick={() => setAsked('close')}>{t('issue.close')}</MenuItem> : <MenuItem icon="rotate-ccw" onClick={() => void attempt(() => api.forge.setOpen(of, 'issue', true))}>{t('issue.reopen')}</MenuItem>)}
          </Menu>
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </div>
      </header>
      {can.includes('update') && <Settable of={of} issue={issue} />}
      {warning && <div className={styles.warning}><Note>{t('forge.part_missing', { reason: warning })}</Note></div>}
      <Conversation of={of} author={author} created={created} body={body} talk={talk} />
      <WriteBox text={text} setText={setText}><Button small disabled={busy || !text.trim()} onClick={() => void send(() => api.forge.comment(of, 'issue', text))}>{t('pr.comment')}</Button></WriteBox>
      {asked === 'close' && <Confirm title={t('issue.close_title', { n: name.replace(/^#/, '') })} text={t('issue.close_body')} action={t('issue.close')} onClose={() => setAsked(null)} onConfirm={() => api.forge.setOpen(of, 'issue', false)} />}
      {asked === 'edit' && <EditIssue of={of} issue={issue} onClose={() => setAsked(null)} />}
    </>
  )
}

/** Where it stands, who has it and how much it matters: each is set where it is read. */
function Settable({ of, issue: { states, assignees, priorities, now, status, assignee, priority } }: { of: ForgeKey; issue: IssuePage }) {
  const [busy, setBusy] = useState(false)
  const change = async (next: IssueChange): Promise<void> => {
    setBusy(true)
    await attempt(() => api.forge.updateIssue(of, next))
    setBusy(false)
  }
  /** What it is now need not be among what it can be set to: a step of a workflow leads away from it. */
  const among = (all: IssuePage['states'], id: string | null): string | null => (all.some((one) => one.id === id) ? id : null)
  const options = (all: IssuePage['states']): { value: string; label: string }[] => all.map(({ id, name }) => ({ value: id, label: name }))
  return (
    <div className={styles.settable}>
      {states.length > 0 && <Select name={t('int.status')} className={styles.choice} disabled={busy} value={among(states, now.state)} placeholder={status} options={options(states)} onChange={(state) => void change({ state })} />}
      {assignees.length > 0
        ? <Select name={t('int.assignee')} className={styles.choice} disabled={busy} value={now.assignee === null ? '' : among(assignees, now.assignee)} placeholder={assignee} options={[{ value: '', label: t('int.unassigned') }, ...options(assignees)]} onChange={(id) => void change({ assignee: id || null })} />
        : <><span className="dim">{assignee || t('int.unassigned')}</span><Button small kind="ghost" disabled={busy} onClick={() => void change({ assignee: '@me' })}>{t('int.assign_me')}</Button></>}
      {priorities.length > 0 && <Select name={t('int.priority')} className={styles.choice} disabled={busy} value={among(priorities, now.priority)} placeholder={priority || t('int.priority')} options={options(priorities)} onChange={(next) => void change({ priority: next })} />}
    </div>
  )
}

function EditIssue({ of, issue, onClose }: { of: ForgeKey; issue: IssuePage; onClose: () => void }) {
  const [title, setTitle] = useState(issue.title)
  const [body, setBody] = useState(issue.body)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.forge.editIssue(of, title.trim(), body)
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog keep title={`${t('issue.edit')} · ${issue.name}`} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={busy || !title.trim()} onClick={() => void save()}>{t('issue.save')}</Button></>}>
      <div className="col gap12">
        <Labelled label={t('issue.title')}><Field autoFocus value={title} onChange={setTitle} /></Labelled>
        <Labelled label={t('issue.body')}><TextArea rows={8} maxRows={18} value={body} onChange={setBody} /></Labelled>
        {error && <Note tone="err">{error}</Note>}
      </div>
    </Dialog>
  )
}
