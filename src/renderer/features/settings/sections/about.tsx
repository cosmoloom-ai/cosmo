import { useEffect, useState } from 'react'
import type { About as Facts, OwnFolder } from '../../../../shared/settings'
import { Button, IconButton } from '../../../kit/button'
import { Markdown } from '../../../kit/markdown'
import { Setting, SettingGroup } from '../../../kit/setting'
import { Mark } from '../../../kit/status'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { SettingsPage, useSettings } from '../page'
import styles from './about.module.css'

const FOLDERS: readonly OwnFolder[] = ['settings', 'log', 'worktrees']

export default function About() {
  const { open } = useSettings()
  const [facts, setFacts] = useState<Facts | null>(null)
  const [licences, setLicences] = useState<string | null>(null)
  const folders = useLive(live.settings.folders, 'all')
  useEffect(() => void attempt(async () => setFacts(await api.settings.about())), [])
  if (licences !== null) return <SettingsPage title={t('about.licences')} onBack={() => setLicences(null)}><div className={styles.licences}><Markdown text={licences} /></div></SettingsPage>
  if (!facts || !folders) return null
  const version = `Cosmo ${facts.version}\n${facts.engines}\n${navigator.userAgent}`
  const copy = (): void => void attempt(async () => {
    await navigator.clipboard.writeText(version)
    toast({ title: t('about.copied'), tone: 'ok' })
  })
  return (
    <SettingsPage>
      <SettingGroup>
        <Setting name="about.version" label={t('update.version', { version: facts.version })} hint={facts.engines} lead={<Mark size={32} />}>
          <IconButton icon="copy" tip={t('about.copy')} onClick={copy} />
          <Button small onClick={() => open('general', 'update.title')}>{t('update.title')}</Button>
        </Setting>
      </SettingGroup>
      <SettingGroup title={t('about.folders')}>
        {FOLDERS.map((folder) => <Setting key={folder} name={`about.${folder}`} hint={folders[folder]}><Button small onClick={() => attempt(() => api.settings.reveal(folder))}>{t('about.show')}</Button></Setting>)}
      </SettingGroup>
      <SettingGroup>
        <Setting name="about.licences" hint={t('about.licences_hint')} onOpen={() => void attempt(async () => setLicences(await api.settings.notices()))} />
      </SettingGroup>
    </SettingsPage>
  )
}
