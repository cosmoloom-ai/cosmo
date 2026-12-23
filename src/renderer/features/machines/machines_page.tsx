import { useEffect, useState } from 'react'
import type { DistroInfo, MachineInfo, SshHost } from '../../../shared/machines'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup } from '../../kit/setting'
import { Cut } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { StateMark } from './state'

const WINDOWS = window.cosmo.platform === 'win32'
/** An SSH configuration can name hundreds of hosts. */
const FIRST = 6

const kindIcon = ({ kind }: Pick<MachineInfo, 'kind'>) => <Icon name={kind === 'wsl' ? 'container' : 'server'} />

/** The machines to work on, and those that could be added. */
export function MachinesPage({ machines, onOpen, onAdd }: { machines: readonly MachineInfo[]; onOpen: (id: string) => void; onAdd: () => void }) {
  return (
    <>
      <SettingGroup name="machines.yours" action={<Button small icon="plus" onClick={onAdd}>{t('machines.add_title')}…</Button>}>
        {machines.map((machine) => <Setting key={machine.id} lead={kindIcon(machine)} label={machine.name} hint={machine.address === machine.name ? undefined : <Cut>{machine.address}</Cut>} onOpen={() => onOpen(machine.id)}><StateMark machine={machine} /></Setting>)}
        {machines.length === 0 && <Setting label={<span className="dim">{t('machines.none')}</span>} hint={t('machines.none_hint')} />}
      </SettingGroup>
      {WINDOWS && <Distros count={machines.length} />}
      <Hosts count={machines.length} />
    </>
  )
}

/** The hosts of the SSH configuration that are not in the list yet. */
function Hosts({ count }: { count: number }) {
  const [hosts, setHosts] = useState<readonly SshHost[]>([])
  const [all, setAll] = useState(false)
  // One that is added or removed is told apart anew.
  useEffect(() => void api.machines.hosts().then(setHosts, () => {}), [count])
  const free = hosts.filter(({ added }) => !added)
  if (free.length === 0) return null
  return (
    <SettingGroup name="machines.from_config" action={!all && free.length > FIRST && <Button small kind="ghost" onClick={() => setAll(true)}>{t('machines.all_hosts', { n: free.length })}</Button>}>
      {(all ? free : free.slice(0, FIRST)).map(({ alias, address, via }) => (
        <Setting key={alias} lead={<Icon name="server" />} label={alias} hint={<Cut>{via ? `${address} · ${t('machines.via', { host: via })}` : address}</Cut>}>
          <Button small aria-label={`${t('machines.add')}: ${alias}`} onClick={() => attempt(() => api.machines.add(alias, ''))}>{t('machines.add')}</Button>
        </Setting>
      ))}
    </SettingGroup>
  )
}

function Distros({ count }: { count: number }) {
  const [distros, setDistros] = useState<readonly DistroInfo[] | null>(null)
  useEffect(() => void api.machines.distros().then(setDistros, () => setDistros([])), [count])
  if (!distros) return null
  const free = distros.filter(({ added }) => !added)
  if (distros.length > 0 && free.length === 0) return null
  return (
    <SettingGroup title={t('machines.wsl')} hint={t('machines.wsl_hint')}>
      {free.map(({ name }) => <Setting key={name} lead={<Icon name="container" />} label={name}><Button small aria-label={`${t('machines.add')}: ${name}`} onClick={() => attempt(() => api.machines.addDistro(name))}>{t('machines.add')}</Button></Setting>)}
      {distros.length === 0 && <Setting label={<span className="dim">{t('machines.no_wsl')}</span>} />}
    </SettingGroup>
  )
}
