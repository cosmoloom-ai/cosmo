import { useState } from 'react'
import type { PluginInfo, PluginPreview } from '../../../shared/plugins'
import { Button } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Setting, SettingGroup } from '../../kit/setting'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { Commands, PluginSwitch, SkillSwitch } from './commands'
import { InstallPlugin } from './install'
import { aboutOf, costOf, skillAbout, skillCost } from './plugins'
import styles from './plugins.module.css'

const FROM = { cosmo: 'plugins.is_cosmo', user: 'plugins.is_user', project: 'plugins.is_project' } as const

/** One plugin: where it is from, its skills, and every command it can run. */
export function PluginDetails({ root, plugin, onSkill, onGone }: { root: string | null; plugin: PluginInfo; onSkill: (name: string) => void; onGone: () => void }) {
  const { id, name, version, from, github, folder, file, skills, commands, problem, on } = plugin
  const [checking, setChecking] = useState(false)
  const [update, setUpdate] = useState<PluginPreview | null>(null)
  const [removing, setRemoving] = useState(false)
  const check = async (): Promise<void> => {
    setChecking(true)
    const found = await attempt(() => api.plugins.prepareUpdate(id))
    setChecking(false)
    if (found) setUpdate(found)
    else if (found === null) toast({ title: t('plugins.up_to_date', { name }), tone: 'ok' })
  }
  return (
    <>
      <SettingGroup>
        <Setting label={problem ? t('plugins.does_not_work') : aboutOf(plugin)} hint={[t(FROM[from]), github ?? folder, version].filter(Boolean).join(' · ')}>
          {github && <Button small disabled={checking} onClick={check}>{t(checking ? 'plugins.catalog_checking' : 'plugins.catalog_check')}</Button>}
          {root && file && <Button small onClick={() => goTo({ place: 'code', file })}>{t('plugins.open_file')}</Button>}
          {from === 'user' && <Button small kind="danger" onClick={() => setRemoving(true)}>{t('common.remove')}…</Button>}
        </Setting>
        {!problem && <PluginSwitch root={root} plugin={plugin} label={t(from === 'project' ? 'plugins.turned_on' : 'plugins.in_every_project')} hint={<>{t('plugins.on_hint')}<span className={styles.cost}>{costOf(plugin)}</span></>} />}
        {from === 'cosmo' && on && root && <PluginSwitch here root={root} plugin={plugin} label={t('plugins.in_this_project')} hint={t('plugins.here_hint')} />}
      </SettingGroup>
      {problem && <Note tone="err">{problem}</Note>}
      {commands.length > 0 && <SettingGroup title={t('plugins.commands')} hint={t(from === 'project' ? 'plugins.commands_project' : 'plugins.commands_hint')}><Commands commands={commands} /></SettingGroup>}
      {skills.length > 0 && <SettingGroup title={t('plugins.its_skills')} hint={t('plugins.its_skills_hint')}>{skills.map((skill) => <SkillSwitch key={skill.name} root={root} plugin={plugin} skill={skill} label={skill.name} hint={<>{skillAbout(skill)}<span className={styles.cost}>{skillCost(skill)}</span></>} onOpen={() => onSkill(skill.name)} />)}</SettingGroup>}
      {update && <InstallPlugin preview={update} onClose={() => setUpdate(null)} />}
      {removing && <Confirm danger title={t('plugins.remove_ask', { name })} text={t(github ? 'plugins.remove_text' : 'plugins.unlink_text')} action={t('common.remove')} onConfirm={async () => { await api.plugins.remove(id); onGone() }} onClose={() => setRemoving(false)} />}
    </>
  )
}
