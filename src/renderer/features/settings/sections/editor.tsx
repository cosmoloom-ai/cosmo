import type { Formatter } from '../../../../core/editor_settings'
import { Segments } from '../../../kit/choice'
import { SavedField, Setting, SettingGroup, SwitchSetting } from '../../../kit/setting'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { useWorkspace, useWorkspaceName } from '../../workspaces/workspaces'
import type { WorkspaceInfo } from '../../../../shared/app'
import { SettingsPage } from '../page'

const set = (change: Parameters<typeof api.editorSettings.set>[0]): void => void attempt(() => api.editorSettings.set(change))

export default function Editor() {
  const settings = useLive(live.editorSettings.all, 'all')
  const workspace = useWorkspace()
  if (!settings) return null
  return (
    <SettingsPage>
      <SettingGroup>
        <SwitchSetting name="eset.word_wrap" on={settings.word_wrap} onChange={(word_wrap) => set({ word_wrap })} />
        <SwitchSetting name="eset.inline_blame" hint={t('eset.inline_blame_hint')} on={settings.inline_blame} onChange={(inline_blame) => set({ inline_blame })} />
      </SettingGroup>
      <SettingGroup title={t('eset.saving')}>
        <SwitchSetting name="eset.final_newline" on={settings.insert_final_newline} onChange={(insert_final_newline) => set({ insert_final_newline })} />
        <Setting name="eset.eol">
          <Segments label={t('eset.eol')} value={settings.eol} onChange={(eol) => set({ eol })} items={[{ value: 'auto', label: t('eset.eol_auto') }, { value: 'lf', label: 'LF' }, { value: 'crlf', label: 'CRLF' }]} />
        </Setting>
        <SwitchSetting name="eset.format_on_save" on={settings.format_on_save} onChange={(format_on_save) => set({ format_on_save })} />
      </SettingGroup>
      {workspace && <ProjectFormatter workspace={workspace} />}
    </SettingsPage>
  )
}

/** The program that formats the files of the project on screen. */
function ProjectFormatter({ workspace }: { workspace: WorkspaceInfo }) {
  const { root } = workspace
  const name = useWorkspaceName(workspace)
  const formatter = useLive(live.editorSettings.formatter, root)
  if (!formatter) return null
  const save = (change: Partial<Formatter>): void => void attempt(() => api.editorSettings.setFormatter(root, { ...formatter, ...change }))
  return (
    <SettingGroup title={t('eset.formatter_in', { name })} hint={t('eset.formatter_hint')}>
      <Setting name="eset.formatter"><SavedField className="mono" style={{ width: 320 }} aria-label={t('eset.formatter')} placeholder="npx prettier --stdin-filepath ${file}" value={formatter.command} onSave={(command) => save({ command })} /></Setting>
      {/* Without a program there is nothing to give files to. */}
      <Setting name="eset.include"><SavedField className="mono" style={{ width: 320 }} aria-label={t('eset.include')} disabled={!formatter.command} value={formatter.include.join(' ')} onSave={(files) => save({ include: files.split(/\s+/).filter(Boolean) })} /></Setting>
    </SettingGroup>
  )
}
