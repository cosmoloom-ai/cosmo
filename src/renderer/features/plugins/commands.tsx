import { type ReactNode, useState } from 'react'
import type { PreviewLine } from '../../../core/plugins/manifest'
import type { PluginInfo, SkillRow } from '../../../shared/plugins'
import { Confirm } from '../../kit/dialog'
import { Setting, SwitchSetting } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { nameOf, whenText } from './plugins'
import styles from './plugins.module.css'

/** Everything a plugin can run, and when. */
export const Commands = ({ commands }: { commands: readonly PreviewLine[] }) => (
  <ul className={styles.commands}>
    {commands.map((line, i) => (
      <li key={i} data-off={line.supported ? undefined : ''}>
        <span>{whenText(line)}{!line.supported && ` (${t('plugins.skipped_here')})`}</span>
        <code>{line.command}</code>
      </li>
    ))}
  </ul>
)

interface SwitchRow {
  root: string | null
  /** The second switch of what is there for every project: only for the one that is open. */
  here?: boolean
  label: string
  hint: ReactNode
  onOpen?: () => void
}

/** Where a switch counts: null is every project. What came with a project is switched there. */
const whereOf = (root: string | null, { from }: PluginInfo, here: boolean): string | null => (from === 'project' || here ? root : null)

/** A row with the switch of a plugin. One that runs commands is turned on only after they were seen. */
export function PluginSwitch({ root, plugin, here = false, ...row }: SwitchRow & { plugin: PluginInfo }) {
  const [asking, setAsking] = useState(false)
  const { on, off_here, problem, commands } = plugin
  const set = (next: boolean) => api.plugins.setOn(whereOf(root, plugin, here), plugin, next)
  const change = (next: boolean): void => {
    if (next && commands.length > 0) setAsking(true)
    else void attempt(() => set(next))
  }
  if (problem) return <Setting {...row}><Tag tone="err">{t('plugins.does_not_work')}</Tag></Setting>
  return (
    <>
      <SwitchSetting {...row} on={here ? !off_here : on} onChange={change} />
      {asking && (
        <Confirm title={t('plugins.turn_on_ask', { name: nameOf(plugin) })} text={t(plugin.from === 'project' ? 'plugins.turn_on_project' : 'plugins.turn_on_text')} action={t('plugins.turn_on')} onConfirm={() => set(true)} onClose={() => setAsking(false)}>
          <Commands commands={commands} />
        </Confirm>
      )}
    </>
  )
}

/** The same for one skill. While its plugin is off there is nothing to switch. */
export function SkillSwitch({ root, plugin, skill, here = false, ...row }: SwitchRow & { plugin: PluginInfo; skill: SkillRow }) {
  return <SwitchSetting {...row} on={here ? !skill.off_here : skill.on} disabled={!plugin.on} onChange={(next) => void attempt(() => api.plugins.setSkillOn(whereOf(root, plugin, here), skill.name, next))} />
}
