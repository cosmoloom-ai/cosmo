import { useState } from 'react'
import type { McpCheck, McpInfo, McpList } from '../../../shared/mcp'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Setting, SettingGroup, SwitchSetting } from '../../kit/setting'
import { Busy } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './mcp.module.css'

/** One server: whether it answers, who gets it where, and how it is reached. */
export function ServerSettings({ server, agents }: { server: McpInfo; agents: McpList['agents'] }) {
  const { id, off, projects, later } = server
  return (
    <>
      <Check key={server.line} server={server} />
      <Reach server={server} />
      <SettingGroup title={t('mcp.agents')} hint={t('mcp.agents_hint')}>
        {agents.map(({ key, name }) => <SwitchSetting key={key} label={name} on={!off.includes(key)} onChange={(on) => attempt(() => api.mcp.setAgent(id, key, on))} />)}
      </SettingGroup>
      <SettingGroup title={t('mcp.workspaces')}>
        {projects.map(({ key, name, on }) => <SwitchSetting key={key} label={<span data-tip={key}>{name}</span>} on={on} onChange={(next) => attempt(() => api.mcp.setProject(id, key, next))} />)}
        <SwitchSetting label={t('mcp.later')} on={later} onChange={(on) => attempt(() => api.mcp.setLater(id, on))} />
      </SettingGroup>
    </>
  )
}

function Check({ server }: { server: McpInfo }) {
  const [state, setState] = useState<McpCheck | 'checking' | null>(null)
  const check = async (): Promise<void> => {
    setState('checking')
    setState((await attempt(() => api.mcp.check(server.id))) ?? null)
  }
  const says = ((): [string, boolean] => {
    if (server.missing) return [t('mcp.missing_hint'), true]
    if (!state || state === 'checking') return [t(server.http && server.values.length === 0 ? 'mcp.agent_signs_in' : server.http ? 'mcp.check_hint' : 'mcp.check_hint_command'), false]
    if (state.state === 'works') return [state.says ? t('mcp.works_as', { name: state.says }) : t('mcp.works'), false]
    if (state.state === 'failed') return [t('mcp.failed', { why: state.why }), true]
    return [t(state.state === 'sign_in' ? 'mcp.wants_sign_in' : 'mcp.refused'), state.state === 'refused']
  })()
  return (
    <SettingGroup>
      <Setting label={t('mcp.answers')} hint={<span role="status" className={says[1] ? styles.error : undefined}>{says[0]}</span>}>
        {state === 'checking' ? <Busy>{t('mcp.checking')}</Busy> : <Button small onClick={check}>{t('mcp.check')}</Button>}
      </Setting>
    </SettingGroup>
  )
}

interface Reached {
  name: string
  line: string
  values: [name: string, value: string][]
}
const same = (a: Reached, b: Reached): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Name, address and values; saved together, since half of a change would not start. */
function Reach({ server }: { server: McpInfo }) {
  const saved: Reached = { name: server.name, line: server.line, values: server.values.map((key) => [key, '']) }
  /** What was written and is not saved. */
  const [draft, setDraft] = useState<Reached | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (draft && same(draft, saved)) setDraft(null)
  const { name, line, values } = draft ?? saved
  const set = (change: Partial<Reached>): void => setDraft({ name, line, values, ...change })
  const change = (at: number, pair: [string, string]): void => set({ values: values.with(at, pair) })
  const undo = (): void => {
    setDraft(null)
    setError(null)
  }
  const save = async (): Promise<void> => {
    if (!draft || !name.trim() || !line.trim()) return
    const kept = values.filter(([key]) => key.trim()).map(([key, value]): [string, string] => [key.trim(), value])
    try {
      const written = await api.mcp.save(server.id, name, line, kept)
      setDraft({ name: name.trim(), line: written, values: kept.map(([key]) => [key, '']) })
      setError(null)
      toast({ id: 'mcp-saved', title: t('mcp.saved', { name: name.trim() }), tone: 'ok' })
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <SettingGroup title={t('mcp.connection')} hint={t('mcp.values_hint')} action={<Button small icon="plus" onClick={() => set({ values: [...values, ['', '']] })}>{t(server.http ? 'mcp.add_header' : 'mcp.add_variable')}</Button>}>
      <Setting label={t('mcp.name')}><div className={styles.wide}><Field data-testid="mcp-name" aria-label={t('mcp.name')} value={name} onChange={(next) => set({ name: next })} onEnter={save} /></div></Setting>
      <Setting label={t(server.http ? 'mcp.url' : 'mcp.command')} below={<Field className="mono" data-testid="mcp-line" aria-label={t(server.http ? 'mcp.url' : 'mcp.command')} value={line} onChange={(next) => set({ line: next })} onEnter={save} />} />
      {values.map(([key, value], at) => (
        // The rows have no other name: two can be empty.
        <div key={at} className={styles.value}>
          <Field className="mono" aria-label={t(server.http ? 'mcp.header' : 'mcp.variable')} placeholder={server.http ? 'Authorization' : 'NAME'} value={key} onChange={(next) => change(at, [next, value])} />
          <Field className="mono" type="password" autoComplete="off" aria-label={t('mcp.value_of', { name: key })} placeholder={t(server.values.includes(key) ? 'mcp.value_saved' : 'mcp.new_value')} value={value} onChange={(next) => change(at, [key, next])} onEnter={save} />
          <IconButton icon="x" tip={t('mcp.remove_value', { name: key })} onClick={() => set({ values: values.toSpliced(at, 1) })} />
        </div>
      ))}
      {draft && (
        <div className={styles.save}>
          {error && <p role="alert" className={styles.error}>{error}</p>}
          <Button small kind="ghost" onClick={undo}>{t('common.cancel')}</Button>
          <Button small kind="primary" disabled={!name.trim() || !line.trim()} onClick={save}>{t('mcp.save')}</Button>
        </div>
      )}
    </SettingGroup>
  )
}
