import type { WorkspaceInfo } from '../../../../shared/app'
import type { Part } from '../../../../shared/design_updates'
import type { ProjectSettings, WorktreeScripts } from '../../../../shared/settings'
import { Button } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Icon } from '../../../kit/icon'
import { SavedArea, SavedField, Setting, SettingGroup, SwitchSetting } from '../../../kit/setting'
import { Empty } from '../../../kit/text'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { openOverlay } from '../../../lib/nav'
import { usePrefs } from '../../../lib/prefs'
import { Tile } from '../../workspaces/switcher'
import { askTrust } from '../../workspaces/trust'
import { chooseFolder, useWorkspace, useWorkspaceName } from '../../workspaces/workspaces'
import { SettingsPage } from '../page'
import { Secrets, Variables } from '../project_env'
import { CommandList } from '../quick_commands'
import { setApp, setPref, useAppSettings } from '../values'
import styles from '../project.module.css'

const COLORS = ['#8b5cf6', '#3b82f6', '#06a3b7', '#22a06b', '#ca8a04', '#dc5a6b', '#c2559b', '#78818f']

export default function Project() {
  const workspace = useWorkspace()
  if (!workspace) return <SettingsPage><Empty icon="folder" title={t('pset.none')} hint={t('pset.none_hint')}><Button kind="primary" onClick={chooseFolder}>{t('project.open_other')}</Button></Empty><Trusted /></SettingsPage>
  return <Page key={workspace.root} workspace={workspace} />
}

function Page({ workspace }: { workspace: WorkspaceInfo }) {
  const { root } = workspace
  const settings = useLive(live.projectSettings.of, root)
  return (
    <SettingsPage title={useWorkspaceName(workspace)}>
      <SettingGroup><Identity workspace={workspace} shown={settings?.shown ?? root} /><Trust workspace={workspace} /></SettingGroup>
      <Updates root={root} />
      {settings && <><Variables root={root} vars={settings.vars} /><Secrets root={root} secrets={settings.secrets} /><Worktrees root={root} settings={settings} /></>}
      <Trusted />
    </SettingsPage>
  )
}

/** The map without `root`, or with a new value for it; empty means the project's own again. */
function changed(map: Record<string, string>, root: string, value: string): Record<string, string> {
  const { [root]: _old, ...others } = map
  return value ? { ...others, [root]: value } : others
}

function Identity({ workspace, shown }: { workspace: WorkspaceInfo; shown: string }) {
  const { root, name } = workspace
  const { ws_names, ws_icons, ws_colors } = usePrefs((prefs) => prefs.sidebar)
  const color = ws_colors[root] ?? ''
  const first = (text: string): string => [...new Intl.Segmenter().segment(text.trim())][0]?.segment ?? ''
  return (
    <>
      <Setting name="pset.name" hint={shown}>
        <SavedField style={{ width: 240 }} aria-label={t('pset.name')} placeholder={name} value={ws_names[root] ?? ''} onSave={(next) => setPref({ sidebar: { ws_names: changed(ws_names, root, next.trim() === name ? '' : next.trim()) } })} />
      </Setting>
      <Setting name="pset.look" hint={t('pset.look_hint')} lead={<Tile workspace={workspace} />}>
        <SavedField style={{ width: 52 }} aria-label={t('pset.icon')} placeholder={name[0]?.toLocaleUpperCase()} value={ws_icons[root] ?? ''} onSave={(next) => setPref({ sidebar: { ws_icons: changed(ws_icons, root, first(next)) } })} />
        <div role="radiogroup" aria-label={t('pset.color')} className={styles.colors}>
          {['', ...COLORS].map((of) => (
            <button key={of} type="button" role="radio" aria-checked={of === color} aria-label={of || t('pset.no_color')} data-tip={of ? undefined : t('pset.no_color')} style={of ? { background: of } : undefined} onClick={() => setPref({ sidebar: { ws_colors: changed(ws_colors, root, of) } })}>
              {of === color && <Icon name="check" size={11} />}
            </button>
          ))}
        </div>
      </Setting>
    </>
  )
}

function Trust({ workspace: { root, trusted } }: { workspace: WorkspaceInfo }) {
  // Without anything that depends on it there is nothing to ask about.
  const trust = (): void => void attempt(async () => ((await api.workspaces.trustQuestion(root)) ? askTrust(root) : api.workspaces.setTrusted(root, true)))
  return (
    <Setting name="pset.trust" hint={t(trusted ? 'pset.trusted_hint' : 'pset.untrusted_hint')}>
      {trusted
        ? <Button small onClick={() => attempt(() => api.workspaces.setTrusted(root, false))}>{t('pset.untrust')}</Button>
        : <Button small onClick={trust}>{t('project.trust')}</Button>}
    </Setting>
  )
}

/** What follows the code of this project by itself. */
function Updates({ root }: { root: string }) {
  const choices = useLive(live.designUpdates.choices, root)
  if (!choices) return null
  const row = (part: Part) => (
    <SwitchSetting
      name={`pset.update_${part}`} hint={t(choices.can ? `pset.update_${part}_hint` : 'pset.updates_cannot')} disabled={!choices.can} on={choices.can && choices[part]}
      onChange={(on) => void attempt(() => api.designUpdates.choose(root, part, on))}
    />
  )
  return (
    <SettingGroup title={t('place.design')} hint={t('pset.updates_hint')} action={<Button small onClick={() => openOverlay('recipes', { action: 'updateDesigns' })}>{t('pset.updates_agent')}</Button>}>
      {row('diagrams')}
      {row('screens')}
      {row('contracts')}
    </SettingGroup>
  )
}

/** Every project the user trusts, open or not, and whether agents take it over. */
function Trusted() {
  const folders = useLive(live.workspaces.trusted, 'all')
  const settings = useAppSettings()
  if (!folders || !settings) return null
  const untrust = (folder: string, name: string): Promise<unknown> => attempt(async () => {
    await api.workspaces.untrust(folder)
    toast({ title: t('pset.untrusted_toast', { name }), tone: 'ok' })
  })
  return (
    <SettingGroup name="pset.trusted" hint={t('pset.trusted_about')}>
      <SwitchSetting name="settings.trust_workspaces" hint={t('settings.trust_workspaces_hint')} on={settings.trust_workspaces} onChange={(trust_workspaces) => setApp({ trust_workspaces })} />
      {folders.map(({ path, name, shown }) => <Setting key={path} label={name} hint={shown}><Button small aria-label={`${t('pset.untrust')}: ${name}`} onClick={() => untrust(path, name)}>{t('pset.untrust')}</Button></Setting>)}
      {folders.length === 0 && <Setting label={<span className="dim">{t('pset.trusted_none')}</span>} />}
    </SettingGroup>
  )
}

/** What Cosmo does in a new worktree of this project, and before one is deleted. What the repository says itself stands under each. */
function Worktrees({ root, settings: { worktree, repository, setup_policy } }: { root: string; settings: ProjectSettings }) {
  const set = (change: Partial<WorktreeScripts>): void => void attempt(() => api.projectSettings.setWorktree(root, change))
  const lines = (text: string): string[] => [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))]
  const script = (key: 'setup' | 'archive', example: string) => (
    <Setting name={`pset.${key}`} hint={t(`pset.${key}_hint`)} below={<>
      <SavedArea className="mono" rows={2} aria-label={t(`pset.${key}`)} placeholder={repository[key] ?? example} value={worktree[key]} onSave={(text) => set({ [key]: text })} />
      {!worktree[key] && repository[key] && <p className={styles.note}>{t('pset.from_repository')}</p>}
    </>} />
  )
  const paths = (key: 'include' | 'shared', example: string) => (
    <Setting name={`pset.${key}`} hint={t(`pset.${key}_hint`)} below={<>
      <SavedArea className="mono" rows={2} aria-label={t(`pset.${key}`)} placeholder={example} value={worktree[key].join('\n')} onSave={(text) => set({ [key]: lines(text) })} />
      {repository[key].length > 0 && <p className={styles.note}>{t('pset.repository_adds', { paths: repository[key].join(', ') })}</p>}
    </>} />
  )
  return (
    <>
      <SettingGroup title={t('pset.worktrees')} hint={t('pset.worktrees_hint')}>
        {script('setup', 'npm ci')}
        <Setting name="side.setup_policy">
          <Segments label={t('side.setup_policy')} value={setup_policy} onChange={(policy) => attempt(() => api.projectSettings.setSetupPolicy(root, policy))} items={(['run', 'ask', 'skip'] as const).map((value) => ({ value, label: t(`side.setup_${value}`) }))} />
        </Setting>
        {script('archive', 'docker compose down')}
        <SwitchSetting name="pset.dependencies" hint={t('pset.dependencies_hint')} on={worktree.dependencies} onChange={(dependencies) => set({ dependencies })} />
        {paths('include', '.env')}
        {paths('shared', 'node_modules')}
      </SettingGroup>
      <CommandList
        name="pset.tabs" title={t('pset.tabs')} hint={t(!worktree.tabs.length && repository.tabs.length ? 'pset.tabs_from_repository' : 'pset.tabs_hint', { tabs: repository.tabs.map(({ title, command }) => title || command).join(', ') })}
        fresh={{ label: '', command: '', color: null as string | null }} commands={worktree.tabs.map(({ title, ...tab }) => ({ ...tab, label: title }))}
        onChange={(tabs) => set({ tabs: tabs.map(({ label, ...tab }) => ({ ...tab, title: label })) })}
      />
    </>
  )
}
