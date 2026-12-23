import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionKey } from '../../../shared/session'
import { flat, type Work, WORK_GROUPS } from '../../../shared/work'
import { Button, IconButton } from '../../kit/button'
import { TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { Menu, MenuItem, MenuLine, MenuTitle } from '../../kit/menu'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { openWork, useWork } from '../work/work'
import { type Doc, useDocInfo } from './doc'
import { nameOf } from './kinds'
import styles from './send_box.module.css'

/** Who was sent something last, by project: most notes on a file go to the same agent. */
const lastSent = new Map<string, string>()

/** The sessions of a project that something can be sent to, those that wait or work first. */
export function useReceivers(root: string): Work[] {
  const work = useWork()
  return useMemo(() => flat(work ?? []).filter((one) => one.root === root && (one.live || one.status !== 'error')).sort((a, b) => WORK_GROUPS.indexOf(a.group) - WORK_GROUPS.indexOf(b.group)), [work, root])
}

/** The items of a menu that chooses an agent. `onNew`: a new task instead. */
export function ReceiverItems({ receivers, chosen, onPick, onNew }: { receivers: readonly Work[]; chosen?: string; onPick: (work: Work) => void; onNew: () => void }) {
  return (
    <>
      <MenuTitle>{t('code.send_to_label')}</MenuTitle>
      {receivers.map((one) => <MenuItem key={one.id} lead={<StatusDot status={one.status} />} hint={one.now || undefined} checked={chosen === undefined ? undefined : one.id === chosen} onClick={() => onPick(one)}>{one.title}</MenuItem>)}
      {receivers.length > 0 && <MenuLine />}
      <MenuItem icon="plus" onClick={onNew}>{t('task.new')}</MenuItem>
    </>
  )
}

/** The lines a selection covers. One that ends at the start of a line does not mean that line. */
export function selectedLines(doc: Doc): { start: number; line: number; anchor: string } {
  const { selection, doc: text } = doc.state!
  const { from, to } = selection.main
  const first = text.lineAt(from)
  let last = text.lineAt(to)
  if (last.number > first.number && to === last.from) last = text.line(last.number - 1)
  return { start: first.number, line: last.number, anchor: last.text }
}

/** Sends the selected lines of a file to an agent, with what the user has to say about them. */
export function SendBox({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const { path } = useDocInfo(doc)
  const { root } = doc
  const [lines] = useState(() => selectedLines(doc))
  const [note, setNote] = useState('')
  const receivers = useReceivers(root)
  const [picked, setPicked] = useState(lastSent.get(root))
  const to = receivers.find(({ id }) => id === picked) ?? receivers[0]
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => void field.current?.focus(), [])

  const place = `${path}:${lines.start < lines.line ? `${lines.start}-${lines.line}` : lines.line}`
  const close = (): void => {
    onClose()
    doc.view?.focus()
  }
  const startTask = (): void => {
    onClose()
    openOverlay('launcher', { prefill: `${note.trim() ? `${note.trim()}\n\n` : ''}@${place} ` })
  }
  const send = async (): Promise<void> => {
    if (!to) return startTask()
    const key: SessionKey = { root: to.root, id: to.id }
    const sent = await attempt(async () => {
      await doc.save()
      await api.files.sendLines(root, key, { path, ...lines, comment: note })
      return true
    })
    if (!sent) return
    lastSent.set(root, to.id)
    toast({ title: t('code.sent_to', { agent: to.title }), tone: 'ok', actions: [{ label: t('code.open'), run: () => openWork(to) }] })
    close()
  }
  return (
    <div ref={useLeave<HTMLDivElement>()} className={styles.box} role="dialog" aria-label={t('code.send_selection')} data-testid="send-box">
      <header>
        <Icon name="message-square-plus" size={13} />
        <span className="cut" data-tip={place} data-tip-when="cut">{nameOf(path)}:{place.slice(path.length + 1)}</span>
        <IconButton icon="x" size={24} iconSize={12} tip={t('common.close')} onClick={close} />
      </header>
      <TextArea ref={field} bare rows={1} maxRows={6} value={note} onChange={setNote} onEnter={() => void send()} onEscape={close} placeholder={t('code.note')} aria-label={t('code.note')} />
      <footer>
        {to && (
          <Menu side="top" trigger={<button type="button" className={styles.to} data-testid="send-to"><AgentGlyph agent={to.agent} size={13} /><span className="cut">{to.title}</span><Icon name="chevron-down" size={12} /></button>}>
            <ReceiverItems receivers={receivers} chosen={to.id} onPick={({ id }) => setPicked(id)} onNew={startTask} />
          </Menu>
        )}
        <span className="grow" />
        <Button small kind="primary" onClick={() => void send()}>{t(to ? 'code.send' : 'task.new')}</Button>
      </footer>
    </div>
  )
}
