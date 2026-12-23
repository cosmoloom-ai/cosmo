import { useState } from 'react'
import type { PreviewLine } from '../../../core/plugins/manifest'
import type { PluginInfo } from '../../../shared/plugins'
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

/** A row with the switch of a plugin. One that runs commands is turned on only after they were seen. */
export function PluginSwitch({ root, plugin, ...row }: { root: string | null; plugin: PluginInfo; label: string; hint: string; onOpen?: () => void }) {
  const [asking, setAsking] = useState(false)
  const { on, locked, from, problem, commands } = plugin
  const change = (next: boolean): void => {
    if (next && commands.length > 0) setAsking(true)
    else void attempt(() => api.plugins.setOn(root, plugin, next))
  }
  // Cosmo's own are turned off by project.
  if (locked || problem || (from === 'cosmo' && !root)) return <Setting {...row}>{locked && <Tag>{t('plugins.always_on')}</Tag>}{problem && <Tag tone="err">{t('plugins.does_not_work')}</Tag>}</Setting>
  return (
    <>
      <SwitchSetting {...row} on={on} onChange={change} />
      {asking && <TurnOn root={root} plugin={plugin} onClose={() => setAsking(false)} />}
    </>
  )
}

function TurnOn({ root, plugin, onClose }: { root: string | null; plugin: PluginInfo; onClose: () => void }) {
  return (
    <Confirm title={t('plugins.turn_on_ask', { name: nameOf(plugin) })} text={t(plugin.from === 'project' ? 'plugins.turn_on_project' : 'plugins.turn_on_text')} action={t('plugins.turn_on')} onConfirm={() => api.plugins.setOn(root, plugin, true)} onClose={onClose}>
      <Commands commands={plugin.commands} />
    </Confirm>
  )
}
