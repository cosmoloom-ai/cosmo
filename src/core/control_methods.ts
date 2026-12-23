import { BROWSER_METHODS } from './browser/methods'
import type { Method } from './control'

/** The app's own methods (terminals by id, sessions, files, notices…). */
export const METHODS: readonly Method[] = [
  { name: 'app.ping', summary: 'Is the app there: its version and pid.', params: [], returns: '{version, pid, protocol}' },
  {
    name: 'workspace.open',
    summary: 'Open a folder as a workspace (or bring it to the front).',
    params: [['path', 'string', true, 'folder']],
    returns: '{root}'
  },
  {
    name: 'workspace.show',
    summary: 'One open workspace.',
    params: [['root', 'string', false, 'default: the caller\'s']],
    returns: '{root, name, branch, agents, terminals}'
  },
  { name: 'terminal.list', summary: "A workspace's terminals.", params: [], returns: '[{id, n, name, cwd, running, title}]' },
  {
    name: 'terminal.show',
    summary: 'One terminal, with how long it has been quiet.',
    params: [['id', 'string', true, 'terminal id']],
    returns: '{id, name, cwd, running, title, quiet_ms}'
  },
  {
    name: 'terminal.read',
    summary: "A terminal's screen as text.",
    params: [['id', 'string', true, 'terminal id'], ['limit', 'integer', false, 'last N lines']],
    returns: '{lines: [string]}'
  },
  {
    name: 'terminal.send',
    summary: 'Type text into a terminal.',
    params: [['id', 'string', true, 'terminal id'], ['text', 'string', true, 'text'], ['enter', 'boolean', false, 'press Enter after']],
    returns: '{}'
  },
  {
    name: 'terminal.create',
    summary: 'Open a terminal (it takes the focus only when asked).',
    params: [['cwd', 'string', false, 'folder'], ['focus', 'boolean', false, 'show it']],
    returns: '{id}'
  },
  {
    name: 'terminal.split',
    summary: 'Split a terminal right or down.',
    params: [['id', 'string', true, 'terminal id'], ['direction', 'string', false, 'right | down']],
    returns: '{id}'
  },
  { name: 'terminal.focus', summary: 'Show a terminal.', params: [['id', 'string', true, 'terminal id']], returns: '{}' },
  {
    name: 'terminal.rename',
    summary: 'Name a terminal; an empty name clears it.',
    params: [['id', 'string', true, 'terminal id'], ['name', 'string', false, 'the name; empty or missing: back to "Terminal N"']],
    returns: '{}'
  },
  { name: 'terminal.close', summary: 'Close a terminal (its shell ends).', params: [['id', 'string', true, 'terminal id']], returns: '{}' },
  { name: 'agent.show', summary: 'One session.', params: [['id', 'string', true, 'run id']], returns: '{id, title, agent, state, …}' },
  {
    name: 'agent.read',
    summary: "A session's terminal as text.",
    params: [['id', 'string', true, 'run id'], ['limit', 'integer', false, 'last N lines']],
    returns: '{text, lines}'
  },
  {
    name: 'agent.send',
    summary: 'A message for a session (typed in, or it resumes the session).',
    params: [['id', 'string', true, 'run id'], ['text', 'string', true, 'message']],
    returns: '{}'
  },
  { name: 'agent.focus', summary: 'Show a session.', params: [['id', 'string', true, 'run id']], returns: '{}' },
  {
    name: 'file.open',
    summary: 'Open a file in the code view.',
    params: [['path', 'string', true, 'file'], ['line', 'integer', false, 'line'], ['focus', 'boolean', false, 'bring the window forward']],
    returns: '{}'
  },
  { name: 'file.diff', summary: "Show a file's changes in Source Control.", params: [['path', 'string', true, 'file']], returns: '{}' },
  {
    name: 'notification.show',
    summary: 'Show an in-app notice.',
    params: [['title', 'string', true, 'title'], ['body', 'string', false, 'text'], ['sound', 'string', false, 'none | done | request']],
    returns: '{}'
  },
  { name: 'config.reload', summary: 'Read settings, shortcuts and theme files again.', params: [], returns: '{warnings: [string]}' },
  {
    name: 'ports.list',
    summary: "Listening ports of the workspace's terminals and agents.",
    params: [['all', 'boolean', false, 'every port on this computer']],
    returns: '[{port, pid, process, address, owner}]'
  },
  { name: 'app.shot', summary: 'A picture of the window as it is, saved as a PNG.', params: [['path', 'string', true, 'the file']], returns: '{path, width, height}' },
  { name: 'window.title', summary: 'Set (without a title: clear) the window title override.', params: [['title', 'string', false, 'title']], returns: '{}' },
  {
    name: 'plugin.pane.open',
    summary: "Open an installed plugin's pane.",
    params: [
      ['plugin_id', 'string', true, 'plugin id'],
      ['entrypoint', 'string', true, 'pane id'],
      ['placement', 'string', false, 'overlay | popup | split | tab | zoomed']
    ],
    returns: '{plugin_id, entrypoint, placement}'
  },
  { name: 'plugin.action.list', summary: "Installed plugins' actions.", params: [], returns: '[{id, title, enabled, command}]' },
  {
    name: 'plugin.action.invoke',
    summary: 'Run a plugin action about what the window shows.',
    params: [
      ['action_id', 'string', true, 'plugin.id.action, or a bare action id'],
      ['plugin_id', 'string', false, 'plugin id'],
      ['selected_text', 'string', false, 'a selection for the context']
    ],
    returns: '{action, command, context}'
  },
  {
    name: 'automation.run',
    summary: 'Run a scheduled automation now (its precheck is skipped).',
    params: [['id', 'string', true, 'automation id'], ['rerun', 'string', false, 'the run this one repeats']],
    returns: '{id, status, session}'
  },
  ...BROWSER_METHODS
]
