import { useState } from 'react'
import { t } from '../../../lib/i18n'
import { useRoot } from '../../../lib/nav'
import { PluginDetails } from '../../plugins/plugin_page'
import { nameOf, type PluginRef, usePlugins } from '../../plugins/plugins'
import { PluginsPage } from '../../plugins/plugins_page'
import { SkillEditor, SkillPage } from '../../plugins/skill_page'
import { SettingsPage } from '../page'

/** A page over the list: a plugin, one of its skills, or a skill of the project. */
type Inner = { plugin: PluginRef; skill?: string } | { edit: string | null }

/** What agents know how to do: Cosmo's own set and what the user added. */
export default function Skills() {
  const root = useRoot()
  const list = usePlugins(root)
  const [inner, setInner] = useState<Inner | null>(null)
  const home = (): void => setInner(null)
  if (inner && 'edit' in inner && root) return <SkillEditor key={inner.edit} root={root} name={inner.edit} onBack={home} onSaved={(edit) => setInner({ edit })} />
  if (inner && 'plugin' in inner) {
    const { plugin: { id, from }, skill } = inner
    const plugin = list?.plugins.find((one) => one.id === id && one.from === from)
    if (plugin && skill) return <SkillPage key={skill} root={root} plugin={plugin} name={skill} onBack={() => setInner({ plugin })} />
    if (plugin) return <SettingsPage key="plugin" title={nameOf(plugin)} onBack={home}><PluginDetails root={root} plugin={plugin} onSkill={(name) => setInner({ plugin, skill: name })} onGone={home} /></SettingsPage>
  }
  return <SettingsPage intro={t('skills.intro')}><PluginsPage root={root} onPlugin={({ id, from }) => setInner({ plugin: { id, from } })} onSkill={(edit) => setInner({ edit })} /></SettingsPage>
}
