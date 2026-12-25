import type { Method } from '../control'

type Param = Method['params'][number]

const TERM: Param = ['terminal', 'string', true, 'terminal handle (ws1.term2), agent terminal (ws1.agent1) or terminal id']
const TERM_OPT: Param = ['terminal', 'string', false, 'terminal handle; default: the calling terminal, else the active one']
const WS_OPT: Param = ['workspace', 'string', false, "workspace handle (ws1) or folder; default: the caller's"]
const AGENT: Param = ['agent', 'string', true, 'agent name, its terminal (ws1.agent1) or its session id']
const FROM: Param = ['from', 'string', true, 'session id of the one that handed it over']
const TASK: Param = ['id', 'string', true, 'its session id']
const TIMEOUT: Param = ['timeout_ms', 'integer', false, 'give up with `timeout` after this long; default: no limit']
const DIRECTION: Param = ['direction', 'string', true, 'left | right | up | down']

/** The methods about workspaces, tabs, terminals and agents (`cosmo api schema`). */
export const METHODS: readonly Method[] = [
  {
    name: 'app.snapshot',
    summary: 'Everything open at once: workspaces, tabs, terminals, layouts and agents.',
    params: [],
    returns: '{version, protocol, active, workspaces, tabs, terminals, layouts, agents}'
  },
  {
    name: 'app.tree',
    summary: 'The workspaces with their tabs, terminals and agents nested.',
    params: [],
    returns: '{workspaces: [workspace + {tabs: [tab + {terminals}], agents}]}'
  },
  {
    name: 'app.status',
    summary: 'What the window shows.',
    params: [],
    returns: '{version, pid, window_active, place, workspace, terminal, agent, agents, inbox, socket}'
  },
  { name: 'workspace.list', summary: 'Open workspaces.', params: [], returns: '{workspaces}' },
  {
    name: 'workspace.create',
    summary: 'Open a folder as a workspace with a first terminal.',
    params: [['cwd', 'string', false, 'folder'], ['name', 'string', false, 'display name'], ['focus', 'boolean', false, 'show it']],
    returns: '{workspace, tab, terminal}'
  },
  { name: 'workspace.get', summary: 'One workspace.', params: [['workspace', 'string', true, 'ws1 or a folder']], returns: 'workspace' },
  { name: 'workspace.focus', summary: 'Show a workspace.', params: [['workspace', 'string', true, 'ws1']], returns: 'workspace' },
  {
    name: 'workspace.rename',
    summary: "Name a workspace (empty: its folder's name).",
    params: [['workspace', 'string', true, 'ws1'], ['name', 'string', false, '']],
    returns: 'workspace'
  },
  {
    name: 'workspace.close',
    summary: 'Close a workspace; its agents and terminals stop.',
    params: [['workspace', 'string', true, 'ws1']],
    returns: '{closed}'
  },
  {
    name: 'workspace.annotate',
    summary: 'Display-only tokens on a workspace.',
    params: [
      ['workspace', 'string', true, 'ws1'],
      ['source', 'string', true, 'who writes them'],
      ['tokens', 'object', false, 'name → text (null removes)'],
      ['seq', 'integer', false, 'older numbers are ignored'],
      ['ttl_ms', 'integer', false, 'forget after']
    ],
    returns: 'workspace'
  },
  { name: 'tab.list', summary: "A workspace's terminal layouts.", params: [WS_OPT], returns: '{tabs}' },
  {
    name: 'tab.create',
    summary: 'A new layout with one terminal.',
    params: [WS_OPT, ['cwd', 'string', false, 'folder'], ['name', 'string', false, ''], ['focus', 'boolean', false, 'show it']],
    returns: '{tab, terminal}'
  },
  { name: 'tab.get', summary: 'One tab.', params: [['tab', 'string', true, 'ws1.tab1']], returns: 'tab' },
  { name: 'tab.focus', summary: 'Show a tab.', params: [['tab', 'string', true, 'ws1.tab1']], returns: 'tab' },
  {
    name: 'tab.rename',
    summary: "Name a tab (its first terminal's name; empty clears).",
    params: [['tab', 'string', true, 'ws1.tab1'], ['name', 'string', false, '']],
    returns: 'tab'
  },
  { name: 'tab.close', summary: 'Close every terminal of a tab.', params: [['tab', 'string', true, 'ws1.tab1']], returns: '{closed}' },
  { name: 'pane.list', summary: 'Shell terminals (of one workspace, or of all).', params: [WS_OPT], returns: '{terminals}' },
  {
    name: 'pane.get',
    summary: "One terminal (default: the caller's, else the active one).",
    params: [TERM_OPT, ['caller', 'string', false, 'COSMO_PANE_ID of the calling terminal']],
    returns: 'terminal'
  },
  {
    name: 'pane.geometry',
    summary: "A terminal's tab layout, which sides touch the edge, and its neighbours.",
    params: [TERM_OPT],
    returns: '{terminal, edges, neighbors, layout}'
  },
  {
    name: 'pane.focus',
    summary: 'Show a terminal, or move the focus in a direction from one.',
    params: [TERM_OPT, ['direction', 'string', false, 'left | right | up | down']],
    returns: '{changed, terminal, reason?}'
  },
  {
    name: 'pane.split',
    summary: 'Open a terminal beside one (never steals focus unless asked).',
    params: [
      TERM_OPT,
      ['direction', 'string', false, 'right | down'],
      ['ratio', 'number', false, "the existing terminal's share"],
      ['cwd', 'string', false, 'folder'],
      ['focus', 'boolean', false, 'show it']
    ],
    returns: 'terminal'
  },
  {
    name: 'pane.resize',
    summary: 'Move the divider on one side of a terminal.',
    params: [TERM_OPT, DIRECTION, ['amount', 'number', false, 'share, default 0.05']],
    returns: '{changed, layout, reason?}'
  },
  {
    name: 'pane.swap',
    summary: 'Swap two terminals of a tab (by direction or by handle).',
    params: [TERM_OPT, ['direction', 'string', false, 'left | right | up | down'], ['with', 'string', false, 'the other terminal']],
    returns: '{changed, layout, reason?}'
  },
  { name: 'pane.rename', summary: 'Name a terminal (empty clears).', params: [TERM, ['name', 'string', false, '']], returns: 'terminal' },
  { name: 'pane.close', summary: 'Close a terminal (its shell ends).', params: [TERM], returns: '{closed}' },
  {
    name: 'pane.read',
    summary: "A terminal's text.",
    params: [
      TERM,
      ['source', 'string', false, 'visible | recent | recent-unwrapped | detection'],
      ['lines', 'integer', false, 'rows'],
      ['format', 'string', false, 'text | ansi']
    ],
    returns: '{terminal, source, format, text, revision, truncated}'
  },
  {
    name: 'pane.input',
    summary: 'Type text (pasted) and then press keys, in one write.',
    params: [TERM, ['text', 'string', false, 'text'], ['keys', 'array', false, 'key names: enter, esc, ctrl+c, up, shift+tab, home, pageup, f1…']],
    returns: '{}'
  },
  {
    name: 'pane.wait',
    summary: 'Wait until a line matches (output already shown counts).',
    params: [
      TERM,
      ['text', 'string', false, 'a line containing this'],
      ['regex', 'string', false, 'or a line matching this'],
      ['source', 'string', false, 'visible | recent'],
      ['lines', 'integer', false, 'rows searched, default 80'],
      TIMEOUT
    ],
    returns: '{terminal, line, revision, text}'
  },
  {
    name: 'pane.annotate',
    summary: 'Display-only notes on a terminal or agent: title, agent label, status texts, tokens.',
    params: [
      TERM,
      ['source', 'string', true, 'who writes them'],
      ['for_agent', 'string', false, 'notes apply only while this agent runs there'],
      ['title', 'string', false, ''],
      ['agent_label', 'string', false, ''],
      ['status_text', 'object', false, 'status → text'],
      ['tokens', 'object', false, 'name → text (null removes)'],
      ['clear', 'array', false, 'title | agent_label | status_text'],
      ['seq', 'integer', false, ''],
      ['ttl_ms', 'integer', false, '']
    ],
    returns: 'terminal or agent'
  },
  {
    name: 'layout.get',
    summary: "A tab's layout as Cosmo's split tree.",
    params: [['tab', 'string', false, 'tab'], TERM_OPT],
    returns: '{tab, workspace, active, tree}'
  },
  {
    name: 'layout.apply',
    summary: 'A new tab from a split tree (replacing `tab` when given).',
    params: [
      WS_OPT,
      ['tab', 'string', false, 'tab to replace'],
      ['tree', 'object', true, '{split, parts} / {terminal}'],
      ['focus', 'boolean', false, 'show it']
    ],
    returns: '{tab, workspace, active, tree}'
  },
  {
    name: 'layout.ratio',
    summary: 'Set the share on one side of a divider.',
    params: [
      ['tab', 'string', true, 'tab'],
      ['split', 'array', false, 'path of part indexes to the split; default: the top one'],
      ['divider', 'integer', false, 'divider index, default 0'],
      ['ratio', 'number', true, '0.1 – 0.9']
    ],
    returns: '{tab, workspace, active, tree}'
  },
  {
    name: 'task.start',
    summary: 'The agent of a session hands work to another one, whose answer goes there by itself.',
    params: [
      ['from', 'string', true, 'session id of the one that asks'], ['task', 'string', true, 'all it has to know'], ['title', 'string', false, 'a few words'], ['to', 'string', false, 'a member of its team'],
      ['agent', 'string', false, 'default: the same'], ['model', 'string', false, 'default: the same'], ['effort', 'string', false, 'how hard it thinks'],
      ['worktree', 'boolean', false, 'in a git worktree of its own, from the last commit'], ['after', 'array', false, 'ids or titles of tasks that have to be done first']
    ],
    returns: '{id, title, agent, model, state, folder, branch, after}'
  },
  { name: 'task.list', summary: 'The work a session handed over.', params: [FROM], returns: '{tasks}' },
  { name: 'task.read', summary: 'One of them, with its answer once there is one.', params: [FROM, TASK], returns: 'task + {answer}' },
  { name: 'task.send', summary: 'Say something to its agent.', params: [FROM, TASK, ['message', 'string', true, 'the message']], returns: '{}' },
  { name: 'task.stop', summary: 'Stop it.', params: [FROM, TASK], returns: '{}' },
  { name: 'project.look_up', summary: 'Where things are in the project of a session, and what was decided and done there.', params: [FROM, ['find', 'string', true, 'a path, a name in the code, or words']], returns: 'text' },
  { name: 'project.decide', summary: 'Keep a decision about the project of a session.', params: [FROM, ['title', 'string', true, 'what was decided'], ['why', 'string', false, 'the reason'], ['files', 'array', false, 'paths it is about']], returns: '{}' },
  {
    name: 'design.updates',
    summary: 'What of Diagrams & Screens Cosmo brings up to date by itself when the code of a project changes; with `part` and `on` turns it on or off.',
    params: [WS_OPT, ['part', 'string', false, 'diagrams, screens or contracts'], ['on', 'boolean', false, 'costs tokens after each change of the code']],
    returns: '{diagrams, screens, contracts, can}'
  },
  {
    name: 'pull.follow',
    summary: 'The pull requests of a project that Cosmo follows: an agent repairs what their checks and reviewers find, and Cosmo pushes it. With `number` and `on` one is followed, or not any more.',
    params: [WS_OPT, ['number', 'integer', false, 'the pull request'], ['on', 'boolean', false, 'costs tokens and pushes; it never merges'], ['cwd', 'string', false, 'a checkout of its repository; default: the project']],
    returns: '[{cwd, number, on, word, detail, tries, most, run}]'
  },
  { name: 'agent.list', summary: 'Agent sessions (of one workspace, or of all).', params: [WS_OPT], returns: '{agents}' },
  { name: 'agent.get', summary: 'One agent session.', params: [AGENT], returns: 'agent' },
  {
    name: 'agent.start',
    summary: 'Start an agent; answers once it takes input.',
    params: [
      ['name', 'string', true, '[a-z][a-z0-9_-]{0,31}'],
      ['kind', 'string', true, 'claude, codex, …'],
      ['terminal', 'string', false, "start in this terminal's folder"],
      ['cwd', 'string', false, 'folder'],
      ['prompt', 'string', false, 'first message'],
      ['team', 'string', false, 'whom it may divide its work among: the name of a team, or any'],
      ['args', 'array', false, 'extra arguments'],
      ['timeout_ms', 'integer', false, 'default 30000']
    ],
    returns: '{agent, argv}'
  },
  {
    name: 'agent.prompt',
    summary: 'Send a prompt (refused while it waits for an answer); optionally wait.',
    params: [AGENT, ['text', 'string', true, 'prompt'], ['wait', 'object', false, '{until: [status], timeout_ms}']],
    returns: 'agent'
  },
  {
    name: 'agent.wait',
    summary: 'Wait for a status (default: idle, done or blocked).',
    params: [AGENT, ['until', 'array', false, 'idle | working | blocked | done | unknown'], TIMEOUT],
    returns: 'agent'
  },
  { name: 'agent.input', summary: "Press keys in the agent's terminal.", params: [AGENT, ['keys', 'array', true, 'key names']], returns: '{}' },
  {
    name: 'agent.rename',
    summary: 'Give an agent an addressable name (none clears).',
    params: [AGENT, ['name', 'string', false, '[a-z][a-z0-9_-]{0,31}']],
    returns: 'agent'
  },
  {
    name: 'agent.explain',
    summary: 'Why an agent shows its state: the signal that decided and every screen rule checked.',
    params: [['agent', 'string', true, 'agent, its terminal, or a shell terminal with an agent in it']],
    returns: 'explain'
  },
  {
    name: 'agent.report',
    summary: 'An agent (its hook or plugin) reports its state and/or session; the reporting source holds the terminal until it releases it.',
    params: [
      TERM,
      ['source', 'string', true, "the integration's stable id"],
      ['agent', 'string', true, "the agent's name"],
      ['state', 'string', false, 'idle | working | blocked | unknown; none: a session report'],
      ['session', 'string', false, "the agent's own session id"],
      ['message', 'string', false, 'why it waits'],
      ['seq', 'integer', false, 'must grow per source']
    ],
    returns: '{applied}'
  },
  {
    name: 'agent.release',
    summary: 'The reporting source lets go of the terminal (its agent quit).',
    params: [TERM, ['source', 'string', true, ''], ['agent', 'string', true, ''], ['seq', 'integer', false, '']],
    returns: '{applied}'
  },
  {
    name: 'detect.rules',
    summary: "Every agent's screen rules: built in or a local file, with warnings; `reload` reads the files again.",
    params: [['reload', 'boolean', false, 'read <config>/screen-rules again']],
    returns: '{dir, agents: [{agent, origin, revision, warning}]}'
  },
  {
    name: 'events.subscribe',
    summary: 'Stream events (socket only).',
    params: [['subscriptions', 'array', true, '[{event, terminal?, status?}]']],
    returns: '{subscribed}, then one event per line'
  }
]
