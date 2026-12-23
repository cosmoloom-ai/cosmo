import { useState } from 'react'
import type { PluginInfo, PluginList, SkillInfo } from '../../../shared/plugins'
import { Button, IconButton } from '../../kit/button'
import { Menu, MenuItem } from '../../kit/menu'
import { Setting, SettingGroup } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { PluginSwitch } from './commands'
import { AddPlugin, NewPlugin } from './install'
import { aboutOf, nameOf, type PluginRef, skillAbout, useDraft, usePlugins } from './plugins'
import { ReviewPlaces } from './review'

interface ListProps {
  root: string | null
  onPlugin: (plugin: PluginRef) => void
  /** null: a new one. */
  onSkill: (name: string | null) => void
}

/** What Cosmo brings, what the user added, and where agents find all of it. */
export function PluginsPage({ root, onPlugin, onSkill }: ListProps) {
  const list = usePlugins(root)
  if (!list) return null
  const own = list.plugins.filter(({ from }) => from === 'cosmo')
  const added = list.plugins.filter(({ from }) => from !== 'cosmo')
  return (
    <>
      <Added root={root} added={added} skills={list.skills} onPlugin={onPlugin} onSkill={onSkill} />
      <SettingGroup title={t('plugins.from_cosmo')} hint={t(root ? 'plugins.from_cosmo_hint' : 'plugins.from_cosmo_no_project')} action={<CatalogMenu {...list.catalog} />}>
        {own.map((plugin) => <PluginRow key={plugin.id} root={root} plugin={plugin} onOpen={() => onPlugin(plugin)} />)}
      </SettingGroup>
      <Places root={root} />
    </>
  )
}

const PluginRow = ({ root, plugin, onOpen }: { root: string | null; plugin: PluginInfo; onOpen: () => void }) => (
  <PluginSwitch root={root} plugin={plugin} label={nameOf(plugin)} hint={plugin.problem ? t('plugins.broken') : aboutOf(plugin)} onOpen={onOpen} />
)

function CatalogMenu({ version, updated }: PluginList['catalog']) {
  const [checking, setChecking] = useState(false)
  const check = async (): Promise<void> => {
    setChecking(true)
    const found = await attempt(() => api.plugins.updateCatalog(), t('plugins.catalog_failed'))
    setChecking(false)
    if (found) toast({ title: t(found.updated ? 'plugins.catalog_updated_to' : 'plugins.catalog_up_to_date', { version: found.version }), tone: 'ok' })
  }
  const reset = (): Promise<unknown> => attempt(async () => toast({ title: t('plugins.catalog_reset_done', { version: await api.plugins.resetCatalog() }), tone: 'ok' }))
  return (
    <Menu align="end" trigger={<IconButton icon="ellipsis" disabled={checking} tip={t(checking ? 'plugins.catalog_checking' : 'plugins.catalog_more', { version })} />}>
      <MenuItem icon="refresh-cw" hint={t('plugins.catalog_version', { version })} onClick={check}>{t('plugins.catalog_check')}</MenuItem>
      {updated && <MenuItem icon="undo-2" onClick={reset}>{t('plugins.catalog_reset')}</MenuItem>}
    </Menu>
  )
}

/** Plugins that were installed or came with the project, and the skills written in it. */
function Added({ root, added, skills, onPlugin, onSkill }: ListProps & { added: PluginInfo[]; skills: SkillInfo[] }) {
  const [adding, setAdding] = useState<'there' | 'new' | null>(null)
  const make = (): void => openOverlay('launcher', { prefill: t('skills.make_prompt'), session: true })
  const menu = (
    <Menu align="end" trigger={<Button small icon="plus">{t('common.add')}</Button>}>
      <MenuItem icon="puzzle" hint={t('plugins.add_menu_hint')} onClick={() => setAdding('there')}>{t('plugins.add_menu')}</MenuItem>
      {root && <MenuItem icon="folder-plus" hint={t('plugins.new_menu_hint')} onClick={() => setAdding('new')}>{t('plugins.new')}</MenuItem>}
      {root && <MenuItem icon="square-pen" hint={t('skills.write_hint')} onClick={() => onSkill(null)}>{t('skills.write')}</MenuItem>}
      {root && <MenuItem icon="wand-sparkles" hint={t('skills.make_hint')} onClick={make}>{t('skills.make')}</MenuItem>}
    </Menu>
  )
  return (
    <SettingGroup title={t('plugins.added')} hint={t('plugins.added_hint')} action={menu}>
      {added.map((plugin) => <PluginRow key={`${plugin.from} ${plugin.id}`} root={root} plugin={plugin} onOpen={() => onPlugin(plugin)} />)}
      {root && <NewSkillRow root={root} onOpen={() => onSkill(null)} />}
      {root && skills.map((skill) => <SkillRow key={skill.name} root={root} skill={skill} onOpen={() => onSkill(skill.name)} />)}
      {added.length + skills.length === 0 && <Setting label={<span className="dim">{t('plugins.none_added')}</span>} />}
      {adding === 'there' && <AddPlugin onClose={() => setAdding(null)} />}
      {adding === 'new' && root && <NewPlugin root={root} onMade={(id) => onPlugin({ id, from: 'project' })} onClose={() => setAdding(null)} />}
    </SettingGroup>
  )
}

function SkillRow({ root, skill, onOpen }: { root: string; skill: SkillInfo; onOpen: () => void }) {
  const [draft] = useDraft(root, skill.name)
  return <Setting label={skill.name} hint={skillAbout(skill)} onOpen={onOpen}><Tag tone={draft ? 'wait' : 'neutral'}>{t(draft ? 'skills.not_saved' : 'skills.one')}</Tag></Setting>
}

/** A new skill somebody began and did not save. */
function NewSkillRow({ root, onOpen }: { root: string; onOpen: () => void }) {
  const [draft] = useDraft(root, null)
  return draft && <Setting label={draft.name || t('skills.new')} hint={draft.description} onOpen={onOpen}><Tag tone="wait">{t('skills.not_saved')}</Tag></Setting>
}

/** Agents outside of Cosmo find the skills only in folders of their own. */
function Places({ root }: { root: string | null }) {
  const everywhere = useLive(live.plugins.everywhere, 'all')
  const [reviewing, setReviewing] = useState<'project' | 'global' | null>(null)
  const state = !everywhere ? undefined : !everywhere.installed ? t('skills.global_not_installed') : everywhere.updates > 0 ? t('skills.global_updates_n', { n: everywhere.updates }) : t('skills.global_current')
  const uninstall = (): Promise<unknown> => attempt(async () => {
    const { removed } = await api.plugins.uninstallEverywhere()
    toast({ title: t('skills.uninstalled', { count: removed }), tone: 'ok' })
  })
  return (
    <SettingGroup title={t('skills.outside')} hint={t('skills.outside_hint')}>
      <Setting label={t('skills.everywhere')} hint={state}>
        {everywhere?.installed && <Button small kind="ghost" onClick={uninstall}>{t('common.remove')}</Button>}
        <Button small onClick={() => setReviewing('global')}>{t(everywhere?.installed ? 'skills.global_update' : 'skills.global_install')}</Button>
      </Setting>
      {root && <Setting label={t('skills.here')} hint={t('skills.here_hint')}><Button small onClick={() => setReviewing('project')}>{t('skills.global_update')}</Button></Setting>}
      {reviewing && <ReviewPlaces root={reviewing === 'project' ? root : null} onClose={() => setReviewing(null)} />}
    </SettingGroup>
  )
}
