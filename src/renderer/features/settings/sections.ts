import type { ComponentType } from 'react'
import { SHORTCUTS } from '../../../shared/shortcuts'
import type { IconName } from '../../kit/icon'
import { later } from '../../lib/later'

/** `end` stands last and has no title. */
export type SectionGroup = 'app' | 'agents' | 'tools' | 'project' | 'end'
export const GROUPS: readonly SectionGroup[] = ['app', 'agents', 'tools', 'project', 'end']

/** One page of the settings. Its title is the text `settings.<id>`. */
export interface Section {
  id: string
  icon: IconName
  group: SectionGroup
  /** The `name` of each of its rows (`<Setting name="…">`), a text key: the search finds them, and opens the page at the row. */
  rows: readonly string[]
  View: ComponentType & { preload: () => void }
}

const MAC = window.cosmo.platform === 'darwin'
const WINDOWS = window.cosmo.platform === 'win32'

export const General = later(() => import('./sections/general'))

/** The pages in the order they are listed in their group, each loaded when the settings are first opened. A page is the default export of `sections/<id>.tsx`, and returns a `SettingsPage`. */
export const SECTIONS: readonly Section[] = [
  {
    id: 'general', icon: 'settings', group: 'app', View: General,
    rows: [
      'settings.language', 'settings.open_last', 'settings.start_at_login', 'settings.menu_bar', 'settings.window_title', 'settings.keep_awake', 'settings.new_tasks_run_in', 'settings.worktree_folder',
      'settings.project_context', 'settings.run_checks', 'settings.lean_start', 'settings.keep_running', 'settings.ask_to_quit', 'settings.running', 'settings.resume_agents', 'settings.continue_cut', 'settings.auto_continue', 'settings.pass_on', 'settings.helper_tokens', 'settings.hibernate', 'settings.terminal_history',
      'update.title', 'update.mode', 'update.channel', 'update.delay', 'guide.title', 'onboarding.reopen', 'settings.cli_path', 'settings.doctor'
    ]
  },
  {
    id: 'appearance', icon: 'palette', group: 'app', View: later(() => import('./sections/appearance')),
    rows: ['settings.theme', 'settings.dark_theme', 'settings.light_theme', 'settings.accent', 'settings.own_colors', 'settings.chat_text', 'settings.chat_width', 'settings.animations', 'settings.window_blur', 'settings.status_bar', 'settings.status_symbols', 'settings.pet']
  },
  {
    id: 'notifications', icon: 'bell', group: 'app', View: later(() => import('./sections/notifications')),
    rows: ['notify.needs_you', 'notify.finished', 'notify.errors', 'settings.notify', 'notify.delay', 'notify.position', 'settings.sound', 'notify.volume', 'notify.sound_request', 'notify.sound_done', 'notify.agent_sounds']
  },
  { id: 'shortcuts', icon: 'keyboard', group: 'app', View: later(() => import('./sections/shortcuts')), rows: [...SHORTCUTS.map(({ label }) => label), 'keys.commands'] },
  { id: 'agents', icon: 'bot', group: 'agents', View: later(() => import('./sections/agents')), rows: ['settings.default_agent', 'accounts.auto_switch', 'recipe.title'] },
  { id: 'teams', icon: 'users', group: 'agents', View: later(() => import('./sections/teams')), rows: ['team.yours', 'team.templates'] },
  { id: 'mcp', icon: 'server', group: 'agents', View: later(() => import('./sections/mcp')), rows: ['mcp.cosmo_server'] },
  { id: 'usage', icon: 'gauge', group: 'agents', View: later(() => import('./sections/usage')), rows: ['usage.limits', 'usage.tokens', 'usage.by_model'] },
  {
    id: 'terminal', icon: 'square-terminal', group: 'tools', View: later(() => import('./sections/terminal')),
    rows: [
      'tset.theme', 'tset.import', 'tset.font', 'tset.font_size', 'tset.line_height', 'tset.zoom', 'tset.cursor', 'tset.pane_veil', 'tset.copy_on_select', 'tset.copied_toast', 'tset.clipboard_write', 'tset.link_actions', 'tset.right_clicks',
      'tset.inline_images', ...(MAC ? ['tset.option_as_alt'] : []), 'tset.scroll_speed', 'tset.scrollback', 'tset.shell', ...(WINDOWS ? [] : ['tset.shell_mode']), 'tset.new_cwd', 'tset.floating_cwd', 'tset.max_terminals', ...(WINDOWS ? ['tset.admin'] : []), 'tset.quick_commands'
    ]
  },
  { id: 'editor', icon: 'file-code', group: 'tools', View: later(() => import('./sections/editor')), rows: ['eset.word_wrap', 'eset.inline_blame', 'eset.final_newline', 'eset.eol', 'eset.format_on_save', 'eset.formatter', 'eset.include'] },
  { id: 'machines', icon: 'monitor', group: 'tools', View: later(() => import('./sections/machines')), rows: ['machines.yours', 'machines.from_config'] },
  { id: 'integrations', icon: 'plug', group: 'tools', View: later(() => import('./sections/integrations')), rows: ['int.code', 'int.issues'] },
  { id: 'voice', icon: 'mic', group: 'tools', View: later(() => import('./sections/voice')), rows: ['voice.language', 'voice.microphone', 'voice.try', 'voice.model'] },
  {
    id: 'project', icon: 'folder', group: 'project', View: later(() => import('./sections/project')),
    rows: ['pset.name', 'pset.look', 'pset.trust', 'pset.update_diagrams', 'pset.update_screens', 'pset.update_contracts', 'project_env.vars', 'project_env.secrets', 'pset.setup', 'pset.archive', 'pset.dependencies', 'pset.include', 'pset.shared', 'side.setup_policy', 'pset.tabs', 'pset.trusted', 'settings.trust_workspaces']
  },
  { id: 'about', icon: 'info', group: 'end', View: later(() => import('./sections/about')), rows: ['about.version', 'about.settings', 'about.log', 'about.worktrees', 'about.licences'] }
]
