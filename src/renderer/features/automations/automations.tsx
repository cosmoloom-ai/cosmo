import { type ReactNode, useState } from 'react'
import { specOf } from '../../../core/providers/catalog'
import type { AutomationDraft, AutomationInfo } from '../../../shared/automations'
import { PageHead } from '../../app/page_head'
import { Button } from '../../kit/button'
import { Switch } from '../../kit/choice'
import { Field } from '../../kit/field'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { StatusDot } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { near } from '../../lib/days'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { useAgents } from '../agents/agents'
import { useWorkspaces } from '../workspaces/workspaces'
import styles from './automations.module.css'
import { Editor } from './editor'
import { One } from './one'
import { draftOf, newDraft, paceText, RUN_STATUS, TEMPLATES } from './words'

/** What is being written: a new one, or a change to one there is. */
export interface Editing {
  id: string | null
  draft: AutomationDraft
}

/** A field to find one by, from this many on. */
const FILTER_FROM = 8

/** Prompts that agents run by themselves: when, what came of it, and the way to change it. */
export default function Automations({ head, root }: { head: ReactNode; root: string }) {
  const list = useLive(live.automations.list, 'all')
  const agents = useAgents()
  const [picked, setPicked] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [query, setQuery] = useState('')
  const one = list?.find(({ id }) => id === picked)
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const shown = (list ?? []).filter(({ name, prompt }) => words.every((word) => `${name} ${prompt}`.toLocaleLowerCase().includes(word)))
  const add = (template?: (typeof TEMPLATES)[number]): void => setEditing({ id: null, draft: newDraft(root, agents?.default_agent ?? 'claude_code', template) })
  const edit = (automation: AutomationInfo): void => setEditing({ id: automation.id, draft: draftOf(automation) })
  const isEmpty = list?.length === 0
  return (
    <>
      <PageHead controls={list && !one && !isEmpty && (
        <>
          {list.length >= FILTER_FROM && <Field small icon="search" className={styles.find} aria-label={t('automations.find')} placeholder={t('automations.find')} value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} />}
          <Menu align="end" trigger={<Button small icon="plus">{t('automations.new')}</Button>}>
            <MenuItem icon="plus" onClick={() => add()}>{t('automations.blank')}</MenuItem>
            <MenuLine />
            {TEMPLATES.map((template) => <MenuItem key={template} hint={t(`automations.tpl.${template}.desc`)} onClick={() => add(template)}>{t(`automations.tpl.${template}.label`)}</MenuItem>)}
          </Menu>
        </>
      )}>{head}</PageHead>
      {list && (
        <div className={styles.scroll}>
          <div className={styles.page}>
            {one ? <One automation={one} onBack={() => setPicked(null)} onEdit={() => edit(one)} />
              : isEmpty ? <Start onAdd={add} />
              : shown.length === 0 ? <p className={styles.hint}>{t('launch.no_match')}</p>
              : shown.map((automation) => <Row key={automation.id} automation={automation} onOpen={() => setPicked(automation.id)} />)}
          </div>
        </div>
      )}
      {editing && <Editor {...editing} onClose={() => setEditing(null)} onSaved={setPicked} />}
    </>
  )
}

function Row({ automation, onOpen }: { automation: AutomationInfo; onOpen: () => void }) {
  const { id, name, agent, workspace, pace, enabled, next, last, open } = automation
  const several = (useWorkspaces()?.open.length ?? 0) > 1 || !open
  const when = !enabled ? t('automations.paused') : !open ? t('automations.closed') : next === null ? '' : t('automations.next', { when: near(next * 1000) })
  return (
    <div className={styles.row} data-off={!enabled || undefined} onClick={onOpen}>
      <button type="button" className={styles.name} onClick={(event) => { event.stopPropagation(); onOpen() }}>
        <b className="cut">{name}</b>
        <small className="cut">{[paceText(pace), specOf(agent).name, several && workspace.split(/[\\/]/).at(-1)].filter(Boolean).join(' · ')}</small>
      </button>
      {last && <span className={styles.last} data-tip={t('automations.last_run', { when: near(last.at * 1000) })}><StatusDot status={RUN_STATUS[last.status]} />{t(`automations.status.${last.status}`)}</span>}
      <span className={styles.when}>{when}</span>
      <span className={styles.switch} onClick={(event) => event.stopPropagation()}><Switch on={enabled} name={`${name}: ${t('automations.enabled')}`} onChange={(on) => attempt(() => api.automations.setEnabled(id, on))} /></span>
    </div>
  )
}

/** Nothing is set up yet: what it is good for, and four ways to begin. */
const Start = ({ onAdd }: { onAdd: (template?: (typeof TEMPLATES)[number]) => void }) => (
  <>
    <h1>{t('automations.empty')}</h1>
    <p className={styles.hint}>{t('automations.empty_text')}</p>
    <div className={styles.templates}>
      {TEMPLATES.map((template) => (
        <button key={template} type="button" onClick={() => onAdd(template)}>
          <b>{t(`automations.tpl.${template}.label`)}</b>
          <span>{t(`automations.tpl.${template}.desc`)}</span>
        </button>
      ))}
    </div>
    <Button kind="primary" icon="plus" onClick={() => onAdd()}>{t('automations.new')}</Button>
  </>
)

