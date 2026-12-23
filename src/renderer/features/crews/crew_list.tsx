import { useEffect, useState } from 'react'
import type { CrewTemplate } from '../../../shared/crews'
import { Button } from '../../kit/button'
import { Setting, SettingGroup } from '../../kit/setting'
import { AgentGlyph, CrewGlyph } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { agentsOf, crewText, useCrews } from './crews'
import styles from './crews.module.css'

const Logos = ({ agents }: { agents: readonly string[] }) => <span className={styles.logos}>{[...new Set(agents)].slice(0, 5).map((agent) => <AgentGlyph key={agent} agent={agent} size={15} />)}</span>

/** The crews of a workspace and what a new one can start from. */
export function CrewList({ root, onOpen }: { root: string; onOpen: (id: string) => void }) {
  const crews = useCrews(root)
  if (!crews) return null
  return (
    <>
      {crews.length > 0 && (
        <SettingGroup>
          {crews.map((crew) => <Setting key={crew.id} label={crew.name || t('crew.unnamed')} hint={crewText(crew)} lead={<CrewGlyph badge={crew.badge!} size={26} />} onOpen={() => onOpen(crew.id)}><Logos agents={agentsOf(crew)} /></Setting>)}
        </SettingGroup>
      )}
      <CrewTemplates root={root} title={t('crew.templates')} onMade={onOpen} />
    </>
  )
}

/** Makes a crew with one press; it can be changed right after. A dialog has the title already. */
export function CrewTemplates({ root, title, onMade }: { root: string; title?: string; onMade: (id: string) => void }) {
  const [templates, setTemplates] = useState<CrewTemplate[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => void api.crews.templates().then(setTemplates, () => {}), [])
  const make = async (template: string | null): Promise<void> => {
    setBusy(true)
    const id = await attempt(() => api.crews.create(root, template))
    setBusy(false)
    if (id) onMade(id)
  }
  return (
    <SettingGroup title={title} hint={t('crew.templates_hint')}>
      {templates.map(({ id, agents }) => (
        <Setting key={id} label={t(`crewtpl.${id}`)} hint={t(`crewtpl.${id}.desc`)}><Logos agents={agents} /><Button small disabled={busy} data-testid={`make-${id}`} onClick={() => make(id)}>{t('crew.make')}</Button></Setting>
      ))}
      <Setting label={t('crew.blank')} hint={t('crew.blank_desc')}><Button small disabled={busy} data-testid="make-blank" onClick={() => make(null)}>{t('crew.make')}</Button></Setting>
    </SettingGroup>
  )
}
