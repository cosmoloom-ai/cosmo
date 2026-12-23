import { useState } from 'react'
import type { PluginInfo, PluginList, SkillRow as Skill } from '../../../shared/plugins'
import { Button, IconButton } from '../../kit/button'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { Setting, SettingGroup, SwitchSetting } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { PluginSwitch } from './commands'
import { AddPlugin, NewPlugin } from './install'
import { OwnThings } from './own_things'
import { aboutOf, costOf, isOn, nameOf, type PluginRef, skillAbout, skillCost, tokens, useDraft, usePlugins } from './plugins'
import styles from './plugins.module.css'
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
  // The skill that writes others; without it an agent would not know how.
  const canMake = own.some((plugin) => isOn(plugin) && plugin.skills.some((skill) => skill.name === 'cosmo-plugin-maker' && isOn(skill)))
  return (
    <>
      <Added root={root} added={added} skills={list.skills} canMake={canMake} onPlugin={onPlugin} onSkill={onSkill} />
      <SettingGroup name="plugins.from_cosmo" hint={list.tokens > 0 ? t('plugins.from_cosmo_hint', { n: tokens(list.tokens) }) : t('plugins.from_cosmo_off')} action={<CatalogMenu {...list.catalog} own={own} />}>
        {own.map((plugin) => <PluginRow key={plugin.id} root={root} plugin={plugin} onOpen={() => onPlugin(plugin)} />)}
      </SettingGroup>
      <OwnThings />
      <Places root={root} />
    </>
  )
}

const PluginRow = ({ root, plugin, onOpen }: { root: string | null; plugin: PluginInfo; onOpen: () => void }) => (
  <PluginSwitch root={root} plugin={plugin} label={nameOf(plugin)} hint={plugin.problem ? t('plugins.broken') : <>{aboutOf(plugin)}<span className={styles.cost}>{costOf(plugin)}</span></>} onOpen={onOpen} />
)

function CatalogMenu({ version, updated, own }: PluginList['catalog'] & { own: readonly PluginInfo[] }) {
  const [checking, setChecking] = useState(false)
  const check = async (): Promise<void> => {
    setChecking(true)
    const found = await attempt(() => api.plugins.updateCatalog(), t('plugins.catalog_failed'))
    setChecking(false)
    if (found) toast({ title: t(found.updated ? 'plugins.catalog_updated_to' : 'plugins.catalog_up_to_date', { version: found.version }), tone: 'ok' })
  }
  const reset = (): Promise<unknown> => attempt(async () => toast({ title: t('plugins.catalog_reset_done', { version: await api.plugins.resetCatalog() }), tone: 'ok' }))
  const all = (on: boolean): void => void attempt(() => api.plugins.setAllOn(on))
  const isAllOn = own.every(({ on, skills }) => on && skills.every((skill) => skill.on))
  return (
    <Menu align="end" trigger={<IconButton icon="ellipsis" disabled={checking} tip={t(checking ? 'plugins.catalog_checking' : 'plugins.catalog_more', { version })} />}>
      {!isAllOn && <MenuItem icon="circle-check" hint={t('plugins.all_on_hint')} onClick={() => all(true)}>{t('plugins.all_on')}</MenuItem>}
      {own.some(({ on }) => on) && <MenuItem icon="ban" hint={t('plugins.all_off_hint')} onClick={() => all(false)}>{t('plugins.all_off')}</MenuItem>}
      <MenuLine />
      <MenuItem icon="refresh-cw" hint={t('plugins.catalog_version', { version })} onClick={check}>{t('plugins.catalog_check')}</MenuItem>
      {updated && <MenuItem icon="undo-2" onClick={reset}>{t('plugins.catalog_reset')}</MenuItem>}
    </Menu>
  )
}

/** Plugins that were installed or came with the project, and the skills written in it. */
function Added({ root, added, skills, canMake, onPlugin, onSkill }: ListProps & { added: PluginInfo[]; skills: Skill[]; canMake: boolean }) {
  const [adding, setAdding] = useState<'there' | 'new' | null>(null)
  const make = (): void => openOverlay('launcher', { prefill: t('skills.make_prompt'), session: true })
  const menu = (
    <Menu align="end" trigger={<Button small icon="plus">{t('common.add')}</Button>}>
      <MenuItem icon="puzzle" hint={t('plugins.add_menu_hint')} onClick={() => setAdding('there')}>{t('plugins.add_menu')}</MenuItem>
      {root && <MenuItem icon="folder-plus" hint={t('plugins.new_menu_hint')} onClick={() => setAdding('new')}>{t('plugins.new')}</MenuItem>}
      {root && <MenuItem icon="square-pen" hint={t('skills.write_hint')} onClick={() => onSkill(null)}>{t('skills.write')}</MenuItem>}
      {root && canMake && <MenuItem icon="wand-sparkles" hint={t('skills.make_hint')} onClick={make}>{t('skills.make')}</MenuItem>}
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

/** One written in the project: it is switched there. */
function SkillRow({ root, skill, onOpen }: { root: string; skill: Skill; onOpen: () => void }) {
  const [draft] = useDraft(root, skill.name)
  const hint = <>{skillAbout(skill)}<span className={styles.cost}>{[t('skills.one'), draft && t('skills.not_saved'), skillCost(skill)].filter(Boolean).join(' · ')}</span></>
  return <SwitchSetting label={skill.name} hint={hint} on={skill.on} onChange={(on) => void attempt(() => api.plugins.setSkillOn(root, skill.name, on))} onOpen={onOpen} />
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
