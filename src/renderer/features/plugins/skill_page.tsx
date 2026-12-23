import { useEffect, useState } from 'react'
import type { PluginInfo, SkillText } from '../../../shared/plugins'
import { Button, IconButton } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Field, Labelled, TextArea } from '../../kit/field'
import { Markdown } from '../../kit/markdown'
import { Setting, SettingGroup } from '../../kit/setting'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { SettingsPage } from '../settings/page'
import { SkillSwitch } from './commands'
import { costWhenOpened, type PluginRef, skillAbout, skillCost, type SkillDraft, useDraft } from './plugins'
import styles from './plugins.module.css'

/** A skill as it is on disk; null while it is read, and when it is gone. */
function useSkill(root: string | null, plugin: PluginRef | null, name: string | null): SkillText | null {
  const [skill, setSkill] = useState<SkillText | null>(null)
  const { id, from } = plugin ?? {}
  useEffect(() => {
    let current = true
    if (name) void attempt(() => api.plugins.skill(root, id && from ? { id, from } : null, name)).then((found) => current && setSkill(found ?? null))
    return () => {
      current = false
    }
  }, [root, id, from, name])
  return skill
}

/** A skill of a plugin, to read and to switch. */
export function SkillPage({ root, plugin, name, onBack }: { root: string | null; plugin: PluginInfo; name: string; onBack: () => void }) {
  const skill = useSkill(root, plugin, name)
  const [open, setOpen] = useState<string | null>(null)
  const row = plugin.skills.find((one) => one.name === name)
  const { from, on } = plugin
  return (
    <SettingsPage title={name} onBack={onBack} intro={skill && skillAbout(skill)}>
      {row && (
        <SettingGroup>
          <SkillSwitch root={root} plugin={plugin} skill={row} label={t(from === 'project' ? 'plugins.turned_on' : 'plugins.in_every_project')} hint={on ? skillCost(row) : t('skills.plugin_off')} />
          {from !== 'project' && on && row.on && root && <SkillSwitch here root={root} plugin={plugin} skill={row} label={t('plugins.in_this_project')} hint={t('plugins.here_hint')} />}
        </SettingGroup>
      )}
      {skill && <Markdown className={styles.body} text={skill.body} />}
      {skill && skill.references.length > 0 && (
        <SettingGroup title={t('skills.references')} hint={t('skills.references_hint')}>
          {skill.references.map((reference) => (
            <Setting key={reference.name} label={reference.name} hint={costWhenOpened(reference.tokens)} below={open === reference.name && <Markdown text={reference.text} />}>
              <Button small kind="ghost" aria-expanded={open === reference.name} onClick={() => setOpen(open === reference.name ? null : reference.name)}>{t(open === reference.name ? 'skills.hide' : 'skills.show')}</Button>
            </Setting>
          ))}
        </SettingGroup>
      )}
    </SettingsPage>
  )
}

interface EditorProps {
  root: string
  /** null: a new one. */
  name: string | null
  onBack: () => void
  /** Saved under this name. */
  onSaved: (name: string) => void
}

/** Writes a skill of the project. What is not saved stays until it is, or is thrown away. */
export function SkillEditor({ root, name, onBack, onSaved }: EditorProps) {
  const saved = useSkill(root, null, name)
  const [draft, setDraft] = useDraft(root, name)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  if (name && !saved) return <SettingsPage title={name} onBack={onBack}>{null}</SettingsPage>
  const before: SkillDraft = saved ?? { name: '', description: '', body: '' }
  const now = draft ?? before
  const change = (patch: Partial<SkillDraft>): void => {
    const next = { name: now.name, description: now.description, body: now.body, ...patch }
    const same = next.name === before.name && next.description === before.description && next.body === before.body
    setDraft(same ? undefined : next)
    setError(null)
  }
  const save = async (): Promise<void> => {
    try {
      const kept = await api.plugins.saveSkill(root, now.name, now.description, now.body)
      setDraft(undefined)
      toast({ title: t('skills.saved', { name: kept }), tone: 'ok' })
      onSaved(kept)
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  const openFile = (): void => goTo({ place: 'code', file: saved!.file!.slice(root.length + 1).replaceAll('\\', '/') })
  const controls = (
    <>
      {saved && <IconButton icon="file-code" tip={t('skills.open_file')} onClick={openFile} />}
      {saved && <IconButton icon="trash" tip={t('skills.delete')} onClick={() => setRemoving(true)} />}
      {draft && <Button small kind="ghost" onClick={() => { setDraft(undefined); setError(null) }}>{t('skills.discard')}</Button>}
      <Button small kind="primary" disabled={!draft || !now.name.trim() || !now.body.trim()} onClick={save}>{t('common.save')}</Button>
    </>
  )
  return (
    <SettingsPage title={name ?? t('skills.new')} onBack={onBack} controls={controls}>
      <div className={styles.editor}>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {!name && <Labelled label={t('skills.name')} hint={t('skills.name_hint')}><Field autoFocus data-testid="skill-name" placeholder="release-notes" value={now.name} onChange={(next) => change({ name: next })} /></Labelled>}
        <Labelled label={t('skills.description')} hint={t('skills.description_hint')}><TextArea rows={2} maxRows={5} data-testid="skill-when" placeholder={t('skills.description_placeholder')} value={now.description} onChange={(next) => change({ description: next.replaceAll('\n', ' ') })} /></Labelled>
        <Labelled label={t('skills.body')} hint={t('skills.body_hint')}><TextArea className="mono" rows={14} maxRows={40} data-testid="skill-body" placeholder={t('skills.body_placeholder')} value={now.body} onChange={(next) => change({ body: next })} /></Labelled>
      </div>
      {removing && <Confirm danger title={t('skills.delete_ask', { name: name! })} text={t('skills.delete_text')} action={t('skills.delete')} onConfirm={async () => { await api.plugins.deleteSkill(root, name!); setDraft(undefined); onBack() }} onClose={() => setRemoving(false)} />}
    </SettingsPage>
  )
}
