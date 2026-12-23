import { useEffect, useState } from 'react'
import type { Permission } from '../../../core/providers'
import type { AgentInfo, AgentList } from '../../../shared/agents'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Select } from '../../kit/menu'
import { SettingGroup, SwitchSetting } from '../../kit/setting'
import { AgentGlyph, Busy, Mark } from '../../kit/status'
import { Cut } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { usePrefs } from '../../lib/prefs'
import { agentOf, PERMISSION_ICONS, permissionHint, permissionText, signedOut, signInText, useAgents } from '../agents/agents'
import { Install, SignIn } from '../agents/run_dialog'
import { setApp, setPref, useAppSettings } from '../settings/values'
import { chooseFolder, openFolder, useWorkedIn, useWorkspace, useWorkspaces } from '../workspaces/workspaces'
import styles from './onboarding.module.css'

const STEPS = ['agents', 'asking', 'project'] as const
/** Agents that are not here yet: the first few; the settings have all. */
const SUGGESTED = 5
const RECENT = 3

/** The first start: which agents are there, what they may do without asking, and the first project. Everything is saved as it is chosen. */
export default function Onboarding() {
  const [at, setAt] = useState(0)
  const step = STEPS[at]!
  const last = at === STEPS.length - 1
  const project = useWorkspace()
  const none = useAgents()?.agents.every(({ installed }) => installed === false)
  const finish = (): void => setPref({ onboarding: 'done' })
  const leave = (): void => {
    finish()
    if (!last) toast({ title: t('onboarding.later') })
  }
  return (
    <Dialog question keep name={t('welcome.title')} width={640} onClose={leave} className={styles.dialog}>
      <header className={styles.head}>
        <Mark size={30} />
        <h2>{t(`onboarding.${step}_title`)}</h2>
        <p>{t(step === 'agents' && none ? 'onboarding.agents_none_sub' : `onboarding.${step}_sub`)}</p>
      </header>
      <div className={styles.body} key={step} data-testid={`onboarding-${step}`}>
        {step === 'agents' ? <Agents /> : step === 'asking' ? <Asking /> : <Project onOpen={finish} />}
      </div>
      <footer className={styles.foot}>
        <Look />
        <ol className={styles.dots} aria-label={t('onboarding.step', { n: at + 1, total: STEPS.length })}>{STEPS.map((name, i) => <li key={name} aria-current={i === at ? 'step' : undefined} />)}</ol>
        <span className={styles.steps}>
          {at > 0 ? <Button onClick={() => setAt(at - 1)}>{t('onboarding.back')}</Button> : <Button kind="ghost" onClick={leave}>{t('onboarding.skip')}</Button>}
          {last ? <Button kind={project ? 'primary' : 'secondary'} onClick={finish}>{t(project ? 'onboarding.finish' : 'onboarding.no_project')}</Button> : <Button kind="primary" autoFocus key={at} onClick={() => setAt(at + 1)}>{t('onboarding.next')}</Button>}
        </span>
      </footer>
    </Dialog>
  )
}

/** The language and the theme: small, as the system's own are right for most. */
function Look() {
  const settings = useAppSettings()
  if (!settings) return <span className={styles.look} />
  return (
    <span className={styles.look}>
      <Select bare name={t('settings.language')} value={settings.locale} onChange={(locale) => setApp({ locale })} options={[{ value: 'system', label: t('settings.language_system') }, { value: 'en', label: 'English' }, { value: 'tr', label: 'Türkçe' }]} />
      <Select bare name={t('settings.theme')} value={settings.theme} onChange={(theme) => setApp({ theme })} options={[{ value: 'system', label: t('settings.system'), icon: 'monitor' }, { value: 'light', label: t('settings.light'), icon: 'sun' }, { value: 'dark', label: t('settings.dark'), icon: 'moon' }]} />
    </span>
  )
}

function Agents() {
  const list = useAgents()
  const [signing, setSigning] = useState<AgentInfo | null>(null)
  const [installing, setInstalling] = useState<AgentInfo | null>(null)
  const [checking, setChecking] = useState(false)
  if (!list || list.agents.every(({ installed }) => installed === null)) return <div className={styles.waiting}><Busy>{t('onboarding.looking')}</Busy></div>
  const here = list.agents.filter(({ installed }) => installed)
  const others = list.agents.filter(({ installed, available }) => installed === false && available).slice(0, SUGGESTED)
  const check = (): Promise<void> => attempt(async () => {
    setChecking(true)
    await api.agents.checkAgain().finally(() => setChecking(false))
  }).then(() => {})
  return (
    <>
      {here.length > 0 && <div className={styles.rows} role="radiogroup" aria-label={t('onboarding.usual')}>{here.map((agent) => <Here key={agent.id} agent={agent} list={list} onSignIn={() => setSigning(agent)} />)}</div>}
      <div className={styles.more}>
        <h3>{t(here.length > 0 ? 'onboarding.more_agents' : 'onboarding.no_agents')}</h3>
        <Button small kind="ghost" icon="refresh-cw" disabled={checking} onClick={check}>{t(checking ? 'login.checking' : 'agents.check_again')}</Button>
      </div>
      <div className={styles.rows}>
        {others.map((agent) => (
          <div key={agent.id} className={styles.row}>
            <AgentGlyph agent={agent.id} size={18} /><b>{agent.name}</b><span className="grow" />
            {agent.install ? <Button small onClick={() => setInstalling(agent)}>{t('agents.install')}</Button> : <Button small kind="ghost" icon="external-link" onClick={() => attempt(() => api.app.openLink(agent.homepage))}>{t('onboarding.homepage')}</Button>}
          </div>
        ))}
      </div>
      {signing && <SignIn agent={signing.id} onClose={() => setSigning(null)} />}
      {installing && <Install agent={installing.id} command={installing.install!} onClose={() => setInstalling(null)} />}
    </>
  )
}

/** One that is here. The one with the mark starts new tasks. */
function Here({ agent, list, onSignIn }: { agent: AgentInfo; list: AgentList; onSignIn: () => void }) {
  const out = signedOut(agent)
  const account = agent.accounts.find(({ active }) => active)
  return (
    <div className={styles.row} data-chosen={agent.id === list.default_agent || undefined}>
      <button type="button" role="radio" aria-checked={agent.id === list.default_agent} aria-label={agent.name} className={styles.choose} onClick={() => attempt(() => api.agents.setDefault(agent.id))} />
      <AgentGlyph agent={agent.id} size={18} /><b>{agent.name}</b>
      <Cut className={styles.state}>{signInText(account, agent.name)}</Cut>
      {out && <Button small onClick={onSignIn}>{t('login.sign_in')}</Button>}
      {agent.id === list.default_agent && <span className={styles.usual}>{t('onboarding.usual_one')}<Icon name="check" size={15} /></span>}
    </div>
  )
}

const MAY: readonly Permission[] = ['plan', 'auto', 'full']

function Asking() {
  const { access, notify, sound } = usePrefs((prefs) => prefs)
  const agents = useAgents()
  const first = agentOf(agents, agents?.default_agent ?? '')
  return (
    <>
      <div className={styles.may} role="radiogroup" aria-label={t('launch.may')}>
        {MAY.map((may) => (
          <button key={may} type="button" role="radio" aria-checked={access === may} onClick={() => setPref({ access: may })}>
            <Icon name={PERMISSION_ICONS[may]} size={18} /><b>{permissionText(may)}</b><span>{permissionHint(first, may)}</span>
          </button>
        ))}
      </div>
      <SettingGroup title={t('onboarding.tell_title')}>
        <SwitchSetting name="settings.notify" label={t('onboarding.tell_notice')} hint={t('onboarding.tell_notice_hint')} on={notify} onChange={(on) => setPref({ notify: on })} />
        <SwitchSetting name="settings.sound" label={t('onboarding.tell_sound')} on={sound} onChange={(on) => setPref({ sound: on })} />
      </SettingGroup>
    </>
  )
}

/** The first project; when one is open already (`cosmo .`, or the tour is seen again) there is nothing to choose. */
function Project({ onOpen }: { onOpen: () => void }) {
  const workspaces = useWorkspaces()
  const project = useWorkspace()
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    if (opened && project) onOpen()
  }, [opened, project, onOpen])
  const open = (how: Promise<void>): void => void how.then(() => setOpened(true))
  const recent = [...(workspaces?.recent ?? []), ...useWorkedIn()].slice(0, RECENT)
  return (
    <>
      {project && <div className={styles.rows}><div className={styles.row}><Icon name="folder" size={16} /><b>{project.name}</b><Cut className={styles.state}>{project.root}</Cut><Icon name="check" size={15} /></div></div>}
      <button type="button" className={styles.folder} data-testid="onboarding-folder" autoFocus={!project} onClick={() => open(chooseFolder())}>
        <Icon name="folder-open" size={22} /><b>{t(project ? 'onboarding.other_folder' : 'onboarding.choose_folder')}</b><span>{t('onboarding.folder_what')}</span>
      </button>
      {recent.length > 0 && <div className={styles.rows}>{recent.map(({ path, name, shown }) => <button key={path} type="button" className={styles.row} onClick={() => open(openFolder(path))}><Icon name="folder" size={16} /><b>{name}</b><Cut className={styles.state}>{shown}</Cut></button>)}</div>}
      <ul className={styles.facts}>{['notes', 'worktrees', 'local'].map((fact) => <li key={fact}><Icon name="check" size={14} />{t(`onboarding.fact_${fact}`)}</li>)}</ul>
    </>
  )
}
