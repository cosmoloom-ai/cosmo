import { useEffect, useState } from 'react'
import type { MachineInfo } from '../../../shared/machines'
import { USUAL } from '../../../shared/ports'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled } from '../../kit/field'
import { Select } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { openPort } from '../ports/port_line'
import styles from './machines.module.css'

/** The number of a port as it is typed; null: it is none. */
const portOf = (typed: string): number | null => (/^\d{1,5}$/.test(typed.trim()) && Number(typed) >= 1 && Number(typed) <= 65_535 ? Number(typed) : null)

/** Leads a port of this computer to one of another machine: picked from what listens there, or typed. */
export function ForwardDialog({ machines, onClose }: { machines: readonly MachineInfo[]; onClose: () => void }) {
  const [id, setId] = useState(machines[0]!.id)
  const machine = machines.find((one) => one.id === id) ?? machines[0]!
  const [remote, setRemote] = useState('')
  const [local, setLocal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const to = portOf(remote)
  const [remoteWrong, localWrong] = [remote.trim() !== '' && to === null, local.trim() !== '' && portOf(local) === null]

  const go = async (): Promise<void> => {
    if (to === null || localWrong || busy) return
    setBusy(true)
    setError(null)
    try {
      const port = await api.machines.forward(machine.id, to, portOf(local))
      toast({ title: t('machines.forwarded', { local: port, remote: to, name: machine.name }), tone: 'ok', actions: [{ label: t('common.open'), run: () => openPort(port) }] })
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog title={t('machines.forward_title')} width={480} onClose={onClose} footer={
      <><Button onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={to === null || localWrong || busy} onClick={go}>{t('machines.forward')}</Button></>
    }>
      <div className="col gap16">
        {machines.length > 1 && <Labelled label={t('machines.machine')}><Select name={t('machines.machine')} value={machine.id} options={machines.map((one) => ({ value: one.id, label: one.name, hint: one.address, icon: 'server' }))} onChange={setId} /></Labelled>}
        <div className={styles.pair}>
          <Labelled label={t('machines.remote_port', { name: machine.name })} error={remoteWrong ? t('machines.bad_port') : null}><Field autoFocus inputMode="numeric" data-testid="forward-remote" value={remote} onChange={setRemote} onEnter={go} invalid={remoteWrong} /></Labelled>
          <Labelled label={t('machines.local_port')} hint={t('machines.local_port_hint')} error={localWrong ? t('machines.bad_port') : null}><Field inputMode="numeric" data-testid="forward-local" value={local} onChange={setLocal} onEnter={go} invalid={localWrong} placeholder={to === null ? undefined : String(to)} /></Labelled>
        </div>
        {error && <Note tone="err">{error}</Note>}
        <Listening key={machine.id} machine={machine} picked={to} onPick={(port) => setRemote(String(port))} />
      </div>
    </Dialog>
  )
}

/** What listens on the machine now. */
function Listening({ machine, picked, onPick }: { machine: MachineInfo; picked: number | null; onPick: (port: number) => void }) {
  const [found, setFound] = useState<readonly number[] | { why: string } | null>(null)
  useEffect(() => {
    let here = true
    api.machines.ports(machine.id).then((ports) => here && setFound(ports), (reason: unknown) => here && setFound({ why: (reason as Error).message }))
    return () => void (here = false)
  }, [machine.id])
  const forwarded = new Set(machine.forwards.map(({ remote }) => remote))
  return (
    <div className="col gap6">
      <h3 className={styles.small}>{t('machines.listening')}</h3>
      {found === null ? <span className={styles.wait}><Busy>{t('machines.state_checking')}</Busy></span>
        : 'why' in found ? <p className="dim">{t('machines.listening_failed', { name: machine.name, why: found.why })}</p>
        : found.length === 0 ? <p className="dim">{t('machines.no_ports')}</p>
        : <div className={styles.ports}>
            {found.map((port) => (
              <button key={port} type="button" className={styles.there} aria-pressed={port === picked} disabled={forwarded.has(port)} onClick={() => onPick(port)}>
                <b>{port}</b><span>{forwarded.has(port) ? t('machines.forwarded_already') : USUAL[port]}</span>
              </button>
            ))}
          </div>}
    </div>
  )
}
