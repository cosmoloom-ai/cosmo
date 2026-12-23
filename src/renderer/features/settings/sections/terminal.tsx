import { useEffect, useState } from 'react'
import type { NewCwd, ShellChoice, TerminalSettings } from '../../../../core/term_settings'
import type { TerminalChoices } from '../../../../main/features/terminal_settings'
import type { WorkspaceInfo } from '../../../../shared/app'
import { joinArgs, splitArgs } from '../../../../shared/args'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Select } from '../../../kit/menu'
import { SavedField, Setting, SettingGroup, Stepper, SwitchSetting } from '../../../kit/setting'
import { attempt } from '../../../kit/toasts'
import { MAC } from '../../../lib/commands'
import { decimal, percent, whole } from '../../../lib/format'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { useWorkspace, useWorkspaceName } from '../../workspaces/workspaces'
import { SettingsPage } from '../page'
import { CommandList, ProjectCommands, QUICK } from '../quick_commands'
import { FontRow, ImportRow, Preview, ThemeRow } from '../terminal_look'

const WINDOWS = window.cosmo.platform === 'win32'
const SHELL_NAMES: Record<ShellChoice, string> = { system: 'tset.shell_system', power_shell: 'PowerShell', cmd: 'cmd', wsl: 'WSL', custom: 'tset.custom_shell' }
const PLACES: Record<NewCwd, string> = { follow: 'tset.cwd_follow', workspace: 'tset.cwd_workspace', home: 'tset.cwd_home', path: 'tset.cwd_path' }

const set = (change: Partial<TerminalSettings>): void => void attempt(() => api.terminalSettings.set(change))

export default function Terminal() {
  const settings = useLive(live.terminalSettings.all, 'all')
  const [choices, setChoices] = useState<TerminalChoices | null>(null)
  useEffect(() => void attempt(async () => setChoices(await api.terminalSettings.choices())), [])
  if (!settings || !choices) return null
  return (
    <SettingsPage>
      <SettingGroup>
        <Preview settings={settings} themes={choices.themes} />
        <ThemeRow settings={settings} themes={choices.themes} onChange={set} />
        <ImportRow />
        <FontRow font={settings.font_family} onChange={set} />
        <Setting name="tset.font_size"><Stepper name={t('tset.font_size')} min={6} max={48} value={settings.font_size} onChange={(font_size) => set({ font_size })} /></Setting>
        <Setting name="tset.line_height"><Stepper name={t('tset.line_height')} min={0.8} max={2} step={0.1} show={(n) => decimal(n, 1)} value={settings.line_height} onChange={(line_height) => set({ line_height })} /></Setting>
        <Setting name="tset.zoom"><Stepper name={t('tset.zoom')} min={0.5} max={3} step={0.1} show={percent} value={settings.zoom} onChange={(zoom) => set({ zoom })} /></Setting>
        <Setting name="tset.cursor">
          <Segments label={t('tset.cursor')} value={settings.cursor_style} onChange={(cursor_style) => set({ cursor_style })} items={(['default', 'block', 'bar', 'underline'] as const).map((value) => ({ value, label: t(`tset.cursor_${value}`) }))} />
        </Setting>
        <SwitchSetting name="tset.pane_veil" on={settings.pane_veil} onChange={(pane_veil) => set({ pane_veil })} />
      </SettingGroup>

      <SettingGroup title={t('tset.group_mouse')}>
        <SwitchSetting name="tset.copy_on_select" on={settings.copy_on_select} onChange={(copy_on_select) => set({ copy_on_select })} />
        <SwitchSetting name="tset.copied_toast" on={settings.copied_toast} onChange={(copied_toast) => set({ copied_toast })} />
        <SwitchSetting name="tset.link_actions" hint={t('tset.link_actions_hint')} on={settings.link_actions} onChange={(link_actions) => set({ link_actions })} />
        <Setting name="tset.scroll_speed"><Stepper name={t('tset.scroll_speed')} min={0.25} max={5} step={0.25} show={(n) => `${decimal(n)}×`} value={settings.scroll_speed} onChange={(scroll_speed) => set({ scroll_speed })} /></Setting>
        <Setting name="tset.scrollback"><NumberField name={t('tset.scrollback')} value={settings.scrollback_lines} min={100} max={1_000_000} onSave={(scrollback_lines) => set({ scrollback_lines })} /></Setting>
        {MAC && <SwitchSetting name="tset.option_as_alt" hint={t('tset.option_as_alt_hint')} on={settings.option_as_alt} onChange={(option_as_alt) => set({ option_as_alt })} />}
      </SettingGroup>

      <SettingGroup title={t('tset.group_programs')}>
        <SwitchSetting name="tset.clipboard_write" hint={t('tset.clipboard_write_hint')} on={settings.clipboard_write} onChange={(clipboard_write) => set({ clipboard_write })} />
        <SwitchSetting name="tset.inline_images" hint={t('tset.inline_images_hint')} on={settings.inline_images} onChange={(inline_images) => set({ inline_images })} />
        <SwitchSetting name="tset.right_clicks" hint={t('tset.right_clicks_hint')} on={settings.right_click_to_programs} onChange={(right_click_to_programs) => set({ right_click_to_programs })} />
      </SettingGroup>

      <SettingGroup title={t('tset.group_new')}>
        <Shell settings={settings} choices={choices} />
        <Setting name="tset.new_cwd" hint={settings.new_cwd === 'follow' ? t('tset.cwd_follow_hint') : undefined} below={settings.new_cwd === 'path' && <FolderField name={t('tset.cwd_folder')} value={settings.cwd_path} onSave={(cwd_path) => set({ cwd_path })} />}>
          <Select name={t('tset.new_cwd')} value={settings.new_cwd} onChange={(new_cwd) => set({ new_cwd })} options={(Object.keys(PLACES) as NewCwd[]).map((value) => ({ value, label: t(PLACES[value]) }))} />
        </Setting>
        <Setting name="tset.floating_cwd" below={<FolderField name={t('tset.floating_cwd')} value={settings.floating_cwd} onSave={(floating_cwd) => set({ floating_cwd })} />} />
        <Setting name="tset.max_terminals">
          <NumberField name={t('tset.max_terminals')} value={settings.max_terminals} min={0} max={10_000} none={t('tset.limit_auto', { n: whole(choices.automatic_limit) })} onSave={(max_terminals) => set({ max_terminals })} />
        </Setting>
        {WINDOWS && <Administrator elevated={choices.elevated} />}
      </SettingGroup>

      <CommandList fresh={QUICK} name="tset.quick_commands" title={t('tset.quick_commands')} hint={t('tset.quick_commands_hint')} commands={settings.quick_commands} onChange={(quick_commands) => set({ quick_commands })} />
      <OfProject />
    </SettingsPage>
  )
}

function OfProject() {
  const workspace = useWorkspace()
  return workspace && <Commands workspace={workspace} />
}
const Commands = ({ workspace }: { workspace: WorkspaceInfo }) => <ProjectCommands root={workspace.root} title={t('tset.qc_project', { name: useWorkspaceName(workspace) })} />

function Shell({ settings: { shell, custom_shell, shell_args, shell_mode }, choices }: { settings: TerminalSettings; choices: TerminalChoices }) {
  const name = (choice: ShellChoice): string => (SHELL_NAMES[choice].includes('.') ? t(SHELL_NAMES[choice]) : SHELL_NAMES[choice])
  return (
    <>
      <Setting
        name="tset.shell"
        below={shell === 'custom' && (
          <div className="row gap8">
            <SavedField className="mono grow" aria-label={t('tset.custom_shell')} placeholder={t('tset.custom_shell_placeholder')} value={custom_shell} onSave={(program) => set({ custom_shell: program.trim() })} />
            <SavedField className="mono" style={{ width: 160 }} aria-label={t('tset.shell_args')} placeholder={t('tset.shell_args_placeholder')} value={joinArgs(shell_args)} onSave={(args) => set({ shell_args: splitArgs(args) })} />
          </div>
        )}
      >
        {/* One that is chosen and gone since stays in the list. */}
        <Select name={t('tset.shell')} value={shell} onChange={(next) => set({ shell: next })} options={choices.shells.filter((choice) => choice.available || choice.shell === shell).map((choice) => ({ value: choice.shell, label: name(choice.shell) }))} />
      </Setting>
      {!WINDOWS && (
        <Setting name="tset.shell_mode" hint={t('tset.shell_mode_hint')}>
          <Segments label={t('tset.shell_mode')} value={shell_mode} onChange={(next) => set({ shell_mode: next })} items={(['auto', 'login', 'non_login'] as const).map((value) => ({ value, label: t(`tset.mode_${value}`) }))} />
        </Setting>
      )}
    </>
  )
}

/** A whole number that is typed. Out of reach, it becomes the nearest one that is not; `none` names what an empty field means (0). */
function NumberField({ name, value, min, max, none, onSave }: { name: string; value: number; min: number; max: number; none?: string; onSave: (value: number) => void }) {
  const save = (text: string): void => {
    const typed = Number(text.replace(/[\s.,_]/g, '') || (none ? 0 : value))
    if (Number.isInteger(typed)) onSave(Math.min(max, Math.max(min, typed)))
  }
  return <SavedField inputMode="numeric" style={{ width: 132 }} aria-label={name} placeholder={none} value={none && !value ? '' : String(value)} onSave={save} />
}

const FolderField = ({ name, value, onSave }: { name: string; value: string; onSave: (folder: string) => void }) => (
  <div className="row gap6">
    <SavedField className="mono grow" aria-label={name} placeholder={t('tset.folder_placeholder')} value={value} onSave={(folder) => onSave(folder.trim())} />
    <IconButton icon="folder-open" size={30} tip={t('settings.choose_folder')} onClick={() => attempt(async () => {
      const chosen = await api.settings.chooseFolder()
      if (chosen) onSave(chosen)
    })} />
  </div>
)

const Administrator = ({ elevated }: { elevated: boolean | null }) => (
  <Setting name="tset.admin" hint={t(elevated === null ? 'tset.admin_unknown' : elevated ? 'tset.admin_yes' : 'tset.admin_no')}>
    {elevated === false && <Button small onClick={() => attempt(() => api.terminalSettings.restartElevated())}>{t('tset.admin_restart')}</Button>}
  </Setting>
)
