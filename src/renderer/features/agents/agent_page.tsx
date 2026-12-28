import { useEffect, useState } from 'react'
import type { AgentKind } from '../../../core/providers'
import { type AgentInfo, type AgentPage as Page, type AgentPatch, effortThatFits, effortsOf } from '../../../shared/agents'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Confirm } from '../../kit/dialog'
import { Field, TextArea } from '../../kit/field'
import { SavedField, Setting, SettingGroup, SwitchSetting } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { AccountRows } from './accounts'
import { agentOf, useAgents } from './agents'
import { InstallButton } from './agents_page'
import styles from './agents_page.module.css'
import { EffortPick, ModelPick, PermissionPick } from './picks'

/** One agent: its sign-in, what its new sessions start with, and how it is started. */
export function AgentSettings({ id }: { id: AgentKind }) {
  const list = useAgents()
  const agent = agentOf(list, id)
  const page = useLive(live.agents.page, id)
  if (!list || !agent || !page) return null
  const change = (patch: AgentPatch): Promise<void | undefined> => attempt(() => api.agents.change(id, patch))
  return (
    <>
      {!agent.installed && (
        <SettingGroup>
          <Setting label={t(agent.installed === null ? 'login.checking' : 'agents.not_here', { agent: agent.name })} hint={t(agent.lost_command === null ? 'agents.not_here_hint' : 'agents.lost_what', { command: page.command })}>
            {agent.lost_command === null ? <InstallButton agent={agent} /> : <Button small onClick={() => change({ command: '' })}>{t('agents.use_usual', { command: page.usual_command })}</Button>}
          </Setting>
        </SettingGroup>
      )}
      {agent.installed && <AccountRows agent={agent} page={page} />}
      {page.key_env && <ApiKey agent={agent} page={page} />}
      {agent.installed && <NewSessions agent={agent} page={page} isDefault={list.default_agent === id} change={change} />}
      <Launch agent={agent} page={page} change={change} />
    </>
  )
}

interface PartProps {
  agent: AgentInfo
  page: Page
  change: (patch: AgentPatch) => Promise<void | undefined>
}

/** The key is written here once; after that only that it is there is known. */
function ApiKey({ agent, page }: Omit<PartProps, 'change'>) {
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const save = async (): Promise<void> => {
    if (!key.trim()) return
    await attempt(() => api.agents.setKey(agent.id, key))
    setKey('')
    setReplacing(false)
  }
  const writing = !page.key_saved || replacing
  return (
    <SettingGroup title={t('settings.api_key')} hint={t('login.key_env', { agent: agent.name, var: page.key_env! })}>
      <Setting
        label={t(page.key_saved ? 'agents.key_there' : 'agents.key_none')}
        below={writing && (
          <div className="row gap8">
            <Field className="grow" type="password" autoComplete="off" autoFocus={replacing} data-testid="api-key" aria-label={t('settings.api_key')} placeholder={t('settings.key_placeholder')} value={key} onChange={setKey} onEnter={save} onEscape={replacing ? () => { setReplacing(false); setKey('') } : undefined} />
            <Button disabled={!key.trim()} onClick={save}>{t('agents.key_save')}</Button>
          </div>
        )}
      >
        {page.key_saved && !replacing && <><Button small onClick={() => setReplacing(true)}>{t('agents.key_replace')}</Button><Button small kind="danger" onClick={() => setForgetting(true)}>{t('agents.key_forget')}</Button></>}
      </Setting>
      {page.key_saved && (
        <Setting label={t('agents.runs_on')} hint={t(page.auth === 'api_key' ? 'agents.runs_on_key' : 'agents.runs_on_login')}>
          <Segments label={t('agents.runs_on')} value={page.auth} onChange={(auth) => attempt(() => api.agents.change(agent.id, { auth }))} items={[{ value: 'subscription', label: t('login.row') }, { value: 'api_key', label: t('settings.api_key') }]} />
        </Setting>
      )}
      {forgetting && <Confirm title={t('agents.key_forget_ask', { agent: agent.name })} text={t('agents.key_forget_text')} action={t('agents.key_forget')} danger onConfirm={() => api.agents.setKey(agent.id, '')} onClose={() => setForgetting(false)} />}
    </SettingGroup>
  )
}

function NewSessions({ agent, page, isDefault, change }: PartProps & { isDefault: boolean }) {
  const { defaults, models, listing } = agent
  const canAsk = agent.installed && page.lists_models
  // As a picker that opens: only when the last answer is old or there is none. Nobody asked, so a failure stays in the log.
  useEffect(() => {
    if (canAsk) void api.agents.listModels(agent.id, 'picker').catch(() => {})
  }, [agent.id, canAsk])
  const efforts = effortsOf(agent, defaults.model)
  const setModel = (model: string): void => void change({ defaults: { model, effort: effortThatFits(effortsOf(agent, model), defaults.effort) } })
  const count = listing ? t('models.refreshing') : models.length ? t('models.listed', { count: models.length }) : t('models.not_listed')
  return (
    <SettingGroup title={t('agents.new_sessions')} hint={t('agents.new_sessions_hint')}>
      <Setting label={t('picker.model')} hint={agent.takes_model ? page.lists_models && count : t('picker.no_model_flag')}>
        {page.lists_models && <IconButton icon="refresh-cw" tip={t('models.refresh')} disabled={listing} onClick={() => attempt(() => api.agents.listModels(agent.id, 'forced'))} />}
        {agent.takes_model && <div className={styles.wide}><ModelPick agent={agent} value={defaults.model} onChange={setModel} /></div>}
      </Setting>
      {efforts.length > 0 && <Setting label={t('picker.effort')}><div className={styles.wide}><EffortPick agent={agent} model={defaults.model} value={defaults.effort} onChange={(effort) => change({ defaults: { effort } })} /></div></Setting>}
      <Setting label={t('picker.permission')}><div className={styles.wide}><PermissionPick agent={agent} value={defaults.permission} onChange={(permission) => change({ defaults: { permission } })} /></div></Setting>
      <SwitchSetting label={t('agents.in_menus')} hint={t(isDefault ? 'agents.in_menus_default' : 'agents.in_menus_hint')} on={!agent.off} disabled={isDefault} onChange={(on) => change({ off: !on })} />
    </SettingGroup>
  )
}

const STATES = { missing: 'integ.missing', installed: 'integ.installed', outdated: 'integ.outdated', no_agent: 'integ.no_agent' } as const

/** How it is started, for those who need another way. */
function Launch({ agent, page, change }: PartProps) {
  const { integration, port } = page
  const [bad, setBad] = useState(false)
  const setPort = (text: string): void => {
    const number = text.trim() ? Number(text) : 11434
    const fits = Number.isInteger(number) && number > 0 && number < 65_536
    setBad(!fits)
    if (fits) void change({ port: number })
  }
  return (
    <SettingGroup title={t('agents.launch')}>
      {page.connects && <SwitchSetting label={t('agents.connect')} hint={t(page.in_terminal ? 'agents.connect_off' : 'agents.connect_on', { agent: agent.name })} on={!page.in_terminal} onChange={(on) => change({ in_terminal: !on })} />}
      {port !== null && <Setting label={t('settings.ollama_port')} hint={bad ? <span role="alert" className={styles.bad}>{t('settings.ollama_bad_port')}</span> : t('agents.ollama_hint')}><div className={styles.port}><SavedField aria-label={t('settings.ollama_port')} inputMode="numeric" invalid={bad} value={String(port)} onSave={setPort} /></div></Setting>}
      {port === null && <Setting label={t('settings.command')} hint={agent.lost_command !== null ? <span role="alert" className={styles.bad}>{t('agents.lost', { command: agent.lost_command })}</span> : t('agents.command_hint', { command: page.usual_command })}><div className={styles.wide}><SavedField className="mono" aria-label={t('settings.command')} value={page.command} onSave={(command) => change({ command })} /></div></Setting>}
      <Setting label={t('agents.args')} hint={t('agents.args_hint')}><div className={styles.wide}><SavedField className="mono" aria-label={t('agents.args')} placeholder="--flag value" value={page.extra_args} onSave={(extra_args) => change({ extra_args })} /></div></Setting>
      {agent.takes_model && <Setting label={t('settings.extra_models')} hint={t('agents.extra_models_hint')}><div className={styles.wide}><SavedField className="mono" aria-label={t('settings.extra_models')} value={page.extra_models.replaceAll('\n', ', ')} onSave={(extra_models) => change({ extra_models })} /></div></Setting>}
      <Setting label={t('agents.env')} hint={t('agents.env_hint')} below={<Variables key={page.env} saved={page.env} onSave={(env) => change({ env })} />} />
      {integration && integration.status !== 'no_agent' && (
        <Setting label={t('integ.title')} hint={t(integration.state ? 'integ.what_state' : 'integ.what_session', { file: integration.file })}>
          <Tag tone={integration.status === 'installed' ? 'ok' : 'neutral'}>{t(STATES[integration.status])}</Tag>
          {integration.status !== 'installed' && <Button small onClick={() => attempt(() => api.agents.setIntegration(agent.id, true))}>{t(integration.status === 'outdated' ? 'integ.update' : 'integ.install')}</Button>}
          {integration.status !== 'missing' && <Button small kind="ghost" onClick={() => attempt(() => api.agents.setIntegration(agent.id, false))}>{t('integ.uninstall')}</Button>}
        </Setting>
      )}
    </SettingGroup>
  )
}

/** What is written stays until it can be saved: a line that is wrong is said and kept. */
function Variables({ saved, onSave }: { saved: string; onSave: (env: string) => unknown }) {
  const [text, setText] = useState(saved)
  return (
    <div className="col gap8">
      <TextArea className="mono" rows={2} maxRows={8} aria-label={t('agents.env')} placeholder="NAME=value" value={text} onChange={setText} onEscape={text === saved ? undefined : () => setText(saved)} />
      {text !== saved && <div className="row gap6"><Button small onClick={() => onSave(text)}>{t('common.save')}</Button><Button small kind="ghost" onClick={() => setText(saved)}>{t('common.cancel')}</Button></div>}
    </div>
  )
}
