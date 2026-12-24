import { useState } from 'react'
import { TEMPLATES } from '../../../../shared/teams'
import { Button, IconButton } from '../../../kit/button'
import { Confirm } from '../../../kit/dialog'
import { Setting, SettingGroup } from '../../../kit/setting'
import { t } from '../../../lib/i18n'
import { TeamEditor } from '../../teams/editor'
import { membersText, nameOf, saveTeams, teamFrom, useTeams } from '../../teams/teams'
import { SettingsPage } from '../page'

/** The user's teams, and one of them when it is opened. They are the same in every project. */
export default function Teams() {
  const teams = useTeams()
  const [open, setOpen] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  if (!teams) return null
  const team = teams.find(({ id }) => id === open)
  const back = (): void => setOpen(null)
  if (team) {
    return (
      <SettingsPage title={nameOf(team)} onBack={back} controls={<IconButton icon="trash" tip={t('team.delete')} onClick={() => setRemoving(true)} />}>
        <TeamEditor team={team} />
        {removing && <Confirm danger title={t('team.delete_ask', { name: nameOf(team) })} text={t('team.delete_text')} action={t('team.delete')} onConfirm={() => { saveTeams(teams.filter(({ id }) => id !== team.id)); back() }} onClose={() => setRemoving(false)} />}
      </SettingsPage>
    )
  }
  const make = (template: (typeof TEMPLATES)[number] | null): void => {
    const made = teamFrom(template)
    saveTeams([...teams, made])
    setOpen(made.id)
  }
  return (
    <SettingsPage intro={t('team.intro')}>
      {teams.length > 0 && <SettingGroup name="team.yours">{teams.map((one) => <Setting key={one.id} label={nameOf(one)} hint={membersText(one)} onOpen={() => setOpen(one.id)} />)}</SettingGroup>}
      <SettingGroup name="team.templates">
        {TEMPLATES.map((template) => <Setting key={template.id} label={t(`team.tpl.${template.id}`)} hint={t(`team.tpl.${template.id}.hint`)}><Button small data-testid={`make-${template.id}`} onClick={() => make(template)}>{t('team.make')}</Button></Setting>)}
        <Setting label={t('team.blank')} hint={t('team.blank_hint')}><Button small data-testid="make-blank" onClick={() => make(null)}>{t('team.make')}</Button></Setting>
      </SettingGroup>
    </SettingsPage>
  )
}
