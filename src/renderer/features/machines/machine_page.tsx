import { type ReactNode, useState } from 'react'
import type { MachineInfo } from '../../../shared/machines'
import { FLOATING } from '../../../shared/terminals'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { SavedField, Setting, SettingGroup, SwitchSetting } from '../../kit/setting'
import { AgentGlyph } from '../../kit/status'
import { Code } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useRoot } from '../../lib/nav'
import { agentOf, useAgents } from '../agents/agents'
import { showOwner } from '../programs/programs'
import { OpenRemoteFolder } from './folder_dialog'
import { ForwardDialog } from './forward_dialog'
import { ForwardRow } from './forward_row'
import { StateIcon, stateText } from './state'
import styles from './machines.module.css'

/** One machine: how it stands and what to do about it, what is on it, and the ports that lead to it. */
export function MachinePage({ machine }: { machine: MachineInfo }) {
  const { id, name, kind, on, state, has, forwards } = machine
  const root = useRoot()
  const [open, setOpen] = useState<'folder' | 'forward' | null>(null)
  const terminal = (): void => void attempt(async () => showOwner({ kind: 'terminal', root: root ?? FLOATING, id: await api.machines.terminal(id, root) }))
  const close = (): void => setOpen(null)
  return (
    <>
      <SettingGroup>
        <Standing machine={machine}>
          <Button small icon="terminal" onClick={terminal}>{t(state === 'auth' || state === 'hostkey' ? 'machines.connect_in_terminal' : 'machines.terminal')}</Button>
          <Button small icon="folder-open" disabled={!on} onClick={() => setOpen('folder')}>{t('machines.open_folder')}…</Button>
        </Standing>
      </SettingGroup>
      {on && has && <There has={has} />}
      {on && kind === 'ssh' && (
        <SettingGroup title={t('machines.forwards')} hint={t('machines.forwards_hint')} action={<Button small icon="plus" onClick={() => setOpen('forward')}>{t('machines.forward_title')}…</Button>}>
          {forwards.length > 0 && <ul className={styles.forwards}>{forwards.map((forward) => <ForwardRow key={forward.local} machine={machine} forward={forward} />)}</ul>}
        </SettingGroup>
      )}
      <SettingGroup>
        <Setting label={t('machines.name')}><SavedField className={styles.name} data-testid="machine-rename" aria-label={t('machines.name')} value={name} onSave={(next) => attempt(() => api.machines.rename(id, next))} /></Setting>
        <SwitchSetting label={t('machines.on')} hint={t('machines.on_hint')} on={on} onChange={(next) => attempt(() => api.machines.setOn(id, next))} />
      </SettingGroup>
      {open === 'folder' && <OpenRemoteFolder machine={machine} onClose={close} />}
      {open === 'forward' && <ForwardDialog machines={[machine]} onClose={close} />}
    </>
  )
}

/** Whether it can be reached; when not, why, and what helps. */
function Standing({ machine, children }: { machine: MachineInfo; children: ReactNode }) {
  const { id, kind, command, on, state, detail } = machine
  const why = !on ? 'off' : state === 'unknown' || state === 'checking' || state === 'online' ? null : state
  const again = kind === 'ssh' && (state === 'online' || state === 'error')
  return (
    <Setting
      lead={<StateIcon {...machine} />} label={stateText(machine)} hint={<Code>{command}</Code>}
      below={why && <div className={styles.why}><p>{t(`machines.why_${why}`)}</p>{on && detail && <pre className={styles.said}>{detail}</pre>}</div>}
    >
      {on && <Button small kind="ghost" disabled={state === 'checking'} onClick={() => attempt(() => (again ? api.machines.reconnect(id) : api.machines.check(id)))}>{t(again ? 'machines.reconnect' : 'machines.check')}</Button>}
      {children}
    </Setting>
  )
}

/** What agents find there: git, and themselves. */
function There({ has: { git, agents } }: { has: NonNullable<MachineInfo['has']> }) {
  const known = useAgents()
  const lead = (there: boolean) => <span className={styles.state} data-state={there ? 'online' : 'auth'}><Icon name={there ? 'circle-check' : 'circle-alert'} size={14} /></span>
  return (
    <SettingGroup title={t('machines.there')}>
      <Setting lead={lead(git !== null)} label="git" hint={git === null ? t('machines.git_hint') : undefined}><span className={styles.stands}>{git ?? t('machines.git_missing')}</span></Setting>
      <Setting lead={lead(agents.length > 0)} label={t('machines.agents')} hint={agents.length === 0 ? t('machines.agents_none') : undefined}>
        {agents.length > 0 && <span className={styles.agents}>{agents.map((kind) => <span key={kind}><AgentGlyph agent={kind} size={14} />{agentOf(known, kind)?.name ?? kind}</span>)}</span>}
      </Setting>
    </SettingGroup>
  )
}
