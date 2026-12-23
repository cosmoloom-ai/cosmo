import { useEffect, useState } from 'react'
import type { Receivers } from '../../../shared/session'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { TextArea } from '../../kit/field'
import { Select } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useWork } from '../work/work'
import styles from './home.module.css'

const ALL = ''
const counted = (key: string, n: number): string => (n === 1 ? t(`${key}_one`) : t(`${key}_n`, { n }))
const idOf = ({ root, crew }: Receivers): string => `${root}\n${crew ?? ''}`

/** One message for every agent that runs, those of one project, or those of one crew. Who gets it is there to read before it is sent. */
export function TellAll({ onClose }: { onClose: () => void }) {
  const work = useWork()
  const [groups, setGroups] = useState<readonly Receivers[] | null>(null)
  const [to, setTo] = useState(ALL)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // Agents end, ask and start while the user writes.
  useEffect(() => {
    let current = true
    void attempt(() => api.sessions.receivers()).then((next) => current && next && setGroups(next))
    return () => {
      current = false
    }
  }, [work])

  const projects = groups?.filter(({ crew }) => crew === null) ?? []
  const all = projects.flatMap(({ agents }) => agents)
  const targets = to === ALL ? all : groups?.find((group) => idOf(group) === to)?.agents ?? []
  const canSend = text.trim() !== '' && targets.length > 0 && !busy
  const send = async (): Promise<void> => {
    if (!canSend) return
    setBusy(true)
    const n = await attempt(() => api.sessions.broadcast(targets.map(({ root, id }) => ({ root, id })), text.trim()), t('chat.send_failed'))
    setBusy(false)
    if (n === undefined) return
    toast({ title: counted('hub.told', n), tone: 'ok' })
    onClose()
  }
  // A project alone, without a crew that works, is everybody.
  const isChoice = to !== ALL || projects.length > 1 || (groups?.length ?? 0) > projects.length
  const options = [{ value: ALL, label: t('hub.all_running'), hint: counted('hub.agents', all.length) }, ...(groups ?? []).map((group) => ({
    value: idOf(group), label: group.crew === null || projects.length === 1 ? group.name : `${group.name} · ${group.project}`, hint: counted('hub.agents', group.agents.length)
  }))]
  return (
    <Dialog title={t('hub.broadcast_placeholder')} width={480} keep={text !== ''} onClose={onClose} footer={
      <>
        <small className="dim grow">{groups && (targets.length === 0 ? t('hub.none_running') : counted('hub.broadcast', targets.length))}</small>
        <Button kind="primary" disabled={!canSend} onClick={send}>{t('hub.send')}</Button>
      </>
    }>
      <div className="col gap12">
        <TextArea autoFocus rows={3} value={text} onChange={setText} onEnter={() => void send()} aria-label={t('hub.broadcast_placeholder')} placeholder={t('hub.broadcast_hint')} />
        {isChoice && <Select name={t('hub.to')} value={to} onChange={setTo} options={options} />}
        <ul className={styles.receivers} aria-label={t('hub.to')}>
          {targets.map(({ root, id, title, agent, waits }) => (
            <li key={`${root} ${id}`}><AgentGlyph agent={agent} size={14} /><span className="cut">{title}</span><small>{[waits && t('hub.waits'), projects.length > 1 && projects.find((one) => one.root === root)?.name].filter(Boolean).join(' · ')}</small></li>
          ))}
        </ul>
        {targets.length > 0 && <small className="dim">{t('hub.broadcast_after')}</small>}
      </div>
    </Dialog>
  )
}
