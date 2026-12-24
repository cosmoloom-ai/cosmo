import { useEffect, useState } from 'react'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Select } from '../../../kit/menu'
import { SavedField, Setting, SettingGroup, SwitchSetting } from '../../../kit/setting'
import { attempt } from '../../../kit/toasts'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { closeOverlay } from '../../../lib/nav'
import { usePrefs } from '../../../lib/prefs'
import { TokenLimit } from '../../teams/token_limit'
import { Doctor } from '../doctor'
import { Guide } from '../guide'
import { SettingsPage } from '../page'
import { StopAgents } from '../stop_agents'
import { Updates } from '../updates'
import { setApp, setPref, useAppSettings } from '../values'

const LANGUAGES = [{ value: 'en', label: 'English' }, { value: 'tr', label: 'Türkçe' }]
/** Minutes a finished agent stays before it sleeps. */
const SLEEP_AFTER = [0, 10, 30, 60, 240]

export default function General() {
  const settings = useAppSettings()
  const prefs = usePrefs((all) => all)
  if (!settings) return null
  return (
    <SettingsPage>
      <SettingGroup>
        <Setting name="settings.language">
          <Select name={t('settings.language')} value={settings.locale} onChange={(locale) => setApp({ locale })} options={[{ value: 'system', label: t('settings.language_system') }, ...LANGUAGES]} />
        </Setting>
        <SwitchSetting name="settings.open_last" on={prefs.open_last} onChange={(open_last) => setPref({ open_last })} />
        <StartAtLogin />
        <SwitchSetting name="settings.menu_bar" label={MAC ? undefined : t('settings.menu_bar_other')} hint={t('settings.menu_bar_hint')} on={prefs.menu_bar} onChange={(menu_bar) => setPref({ menu_bar })} />
        <Setting name="settings.keep_awake">
          <Segments label={t('settings.keep_awake')} value={prefs.keep_awake} onChange={(keep_awake) => setPref({ keep_awake })} items={(['on', 'agent', 'off'] as const).map((value) => ({ value, label: t(`awake.${value}`) }))} />
        </Setting>
        <Setting name="settings.window_title" hint={t('settings.window_title_hint')}>
          <SavedField style={{ width: 240 }} aria-label={t('settings.window_title')} placeholder="Cosmo" value={prefs.window_title} onSave={(window_title) => setPref({ window_title: window_title.trim() })} />
        </Setting>
      </SettingGroup>

      <SettingGroup title={t('settings.new_tasks')}>
        <Setting name="settings.new_tasks_run_in" hint={t(prefs.new_worktree ? 'settings.new_worktree_hint' : 'settings.current_branch_hint')}>
          <Segments label={t('settings.new_tasks_run_in')} value={prefs.new_worktree ? 'worktree' : 'branch'} onChange={(where) => setPref({ new_worktree: where === 'worktree' })} items={[{ value: 'worktree', label: t('task.new_worktree'), icon: 'git-branch' }, { value: 'branch', label: t('task.current_branch') }]} />
        </Setting>
        <WorktreeFolder own={settings.worktree_dir !== null} />
        <SwitchSetting name="settings.project_context" hint={t('settings.project_context_hint')} on={settings.project_context} onChange={(project_context) => setApp({ project_context })} />
        <SwitchSetting name="settings.run_checks" hint={t('settings.run_checks_hint')} on={settings.run_checks} onChange={(run_checks) => setApp({ run_checks })} />
        <SwitchSetting name="settings.lean_start" hint={t('settings.lean_start_hint')} on={settings.lean_start} onChange={(lean_start) => setApp({ lean_start })} />
      </SettingGroup>

      <SettingGroup title={t('settings.background')}>
        <SwitchSetting name="settings.keep_running" on={settings.keep_running_in_background} onChange={(keep_running_in_background) => setApp({ keep_running_in_background })} />
        <SwitchSetting name="settings.ask_to_quit" on={prefs.ask_to_quit} onChange={(ask_to_quit) => setPref({ ask_to_quit })} />
        <Running />
        <SwitchSetting name="settings.resume_agents" on={settings.resume_agents_on_restore} onChange={(resume_agents_on_restore) => setApp({ resume_agents_on_restore })} />
        {settings.resume_agents_on_restore && <SwitchSetting name="settings.continue_cut" hint={t('settings.continue_cut_hint')} on={settings.continue_cut_turns} onChange={(continue_cut_turns) => setApp({ continue_cut_turns })} />}
        <SwitchSetting name="settings.auto_continue" on={settings.auto_continue_after_limit} onChange={(auto_continue_after_limit) => setApp({ auto_continue_after_limit })} />
        <SwitchSetting name="settings.pass_on" hint={t('settings.pass_on_hint')} on={settings.pass_on_after_limit} onChange={(pass_on_after_limit) => setApp({ pass_on_after_limit })} />
        <Setting name="settings.helper_tokens" hint={t('settings.helper_tokens_hint')}>
          <TokenLimit name={t('settings.helper_tokens')} none={t('settings.no_limit')} value={settings.helper_max_tokens} onChange={(helper_max_tokens) => setApp({ helper_max_tokens })} />
        </Setting>
        <Setting name="settings.hibernate" hint={t('settings.hibernate_hint')}>
          <Select
            name={t('settings.hibernate')} value={String(settings.hibernate_after_mins)} onChange={(mins) => setApp({ hibernate_after_mins: Number(mins) })}
            options={[...new Set([...SLEEP_AFTER, settings.hibernate_after_mins])].sort((a, b) => a - b).map((mins) => ({ value: String(mins), label: mins ? t('settings.after_minutes', { n: mins }) : t('settings.never') }))}
          />
        </Setting>
        <SwitchSetting name="settings.terminal_history" hint={t('settings.terminal_history_hint')} on={settings.terminal_history} onChange={(terminal_history) => setApp({ terminal_history })} />
      </SettingGroup>

      <Updates />
      <Guide />
      <SettingGroup>
        <Setting name="onboarding.reopen"><Button small onClick={showOnboarding}>{t('onboarding.reopen_button')}</Button></Setting>
        <Doctor />
      </SettingGroup>
    </SettingsPage>
  )
}

function showOnboarding(): void {
  setPref({ onboarding: 'pending' })
  closeOverlay()
}

/** The system keeps this one: the user may have changed it there. Not where Cosmo runs from its sources. */
function StartAtLogin() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => void api.app.startsAtLogin().then(setOn, () => {}), [])
  if (on === null) return null
  return <SwitchSetting name="settings.start_at_login" on={on} onChange={async (next) => {
    await attempt(() => api.app.setStartAtLogin(next))
    setOn(await api.app.startsAtLogin())
  }} />
}

/** Where new worktrees go; the user's own folder, or Cosmo's. */
function WorktreeFolder({ own }: { own: boolean }) {
  const folders = useLive(live.settings.folders, 'all')
  const choose = async (): Promise<void> => {
    const worktree_dir = await attempt(() => api.settings.chooseFolder())
    if (worktree_dir) setApp({ worktree_dir })
  }
  return (
    <Setting name="settings.worktree_folder" hint={folders?.worktrees}>
      {own && <IconButton icon="rotate-ccw" tip={t('settings.default_folder')} onClick={() => setApp({ worktree_dir: null })} />}
      <Button small onClick={choose}>{t('settings.choose')}</Button>
    </Setting>
  )
}

function Running() {
  const agents = useLive(live.settings.running, 'all')?.agents ?? 0
  const [asking, setAsking] = useState(false)
  return (
    <Setting name="settings.running" hint={agents ? t('settings.running_count', { n: agents }) : t('settings.running_none')}>
      {agents > 0 && <Button small kind="danger" onClick={() => setAsking(true)}>{t('settings.stop_agents')}</Button>}
      {asking && <StopAgents agents={agents} onClose={() => setAsking(false)} />}
    </Setting>
  )
}
