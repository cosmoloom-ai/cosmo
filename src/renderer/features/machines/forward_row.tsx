import type { ForwardInfo, MachineInfo } from '../../../shared/machines'
import { USUAL } from '../../../shared/ports'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Cut } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { PortLine } from '../ports/port_line'
import styles from './machines.module.css'

/** A port here that leads to one of another machine. */
export function ForwardRow({ machine: { id, name }, forward: { local, remote, state, detail } }: { machine: MachineInfo; forward: ForwardInfo }) {
  const usual = USUAL[remote]
  const runs = state === 'running' || state === 'starting'
  return (
    <PortLine
      port={local} answers={state === 'running'} what={<Cut>{usual ? t('machines.leads_to_usual', { remote, name, usual }) : t('machines.leads_to', { remote, name })}</Cut>}
      detail={state === 'failed' ? <span className={styles.failed}><Icon name="circle-x" size={12} /><Cut>{detail ? t('machines.fwd_failed', { why: detail }) : t('machines.fwd_failed_alone')}</Cut></span> : t(`machines.fwd_${state}`)}
    >
      {runs ? <IconButton icon="square-stop" tip={t('machines.fwd_stop')} onClick={() => attempt(() => api.machines.stopForward(local))} />
        : <IconButton icon={state === 'failed' ? 'refresh-cw' : 'play'} tip={t(state === 'failed' ? 'machines.fwd_again' : 'machines.fwd_start')} onClick={() => attempt(() => api.machines.startForward(id, local))} />}
      <IconButton icon="trash" tip={t('machines.fwd_remove')} onClick={() => attempt(() => api.machines.removeForward(id, local))} />
    </PortLine>
  )
}
