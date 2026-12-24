import { command, MANY, type Command, type Group, type Section } from '../command'

const workspaces = () => import('../workspaces')
const panes = () => import('../panes')
const agents = () => import('../agents')
const reports = () => import('../reports')
const layouts = () => import('../layouts')
const windows = () => import('../window')
const integrations = () => import('../integrations')

/** The terminal meant: `--pane ID`, or the one this runs in (`--current`). */
const named = { pane: 'text', current: 'switch' } as const
const byPane = { '--terminal': 'pane' } as const
const creating = { cwd: 'text', name: 'text', focus: 'switch' } as const
const reading = { source: 'text', lines: 'count', format: 'text', ansi: 'switch' } as const
const annotating = { source: 'text', token: 'list', clearToken: 'list', seq: 'count', ttlMs: 'count' } as const
const reporting = { ...named, source: 'text', agent: 'text', seq: 'count' } as const
const HERE = '[--pane TERM | --current]'
const READING = '[--source visible|recent|recent-unwrapped|detection] [--lines N] [--format text|ansi] [--ansi]'

const WORKSPACE: Group = {
  name: 'workspace|workspaces',
  compact: true,
  commands: [
    command({ name: '[list|ls]', run: async (c) => (await workspaces()).list(c) }),
    command({
      name: 'create|new',
      usage: '[--cwd PATH] [--name TEXT] [--focus]',
      flags: creating,
      also: { '--label': 'name' },
      run: async (c, a) => (await workspaces()).create(c, a)
    }),
    command({ name: 'get|show', usage: '<ws>', takes: 1, run: async (c, a) => (await workspaces()).act(c, a, 'get') }),
    command({ name: 'focus', usage: '<ws>', takes: 1, run: async (c, a) => (await workspaces()).act(c, a, 'focus') }),
    command({ name: 'close', usage: '<ws>', takes: 1, run: async (c, a) => (await workspaces()).act(c, a, 'close') }),
    command({
      name: 'rename',
      usage: '<ws> <name>|--clear',
      takes: [1, MANY],
      text: 1,
      flags: { clear: 'switch' },
      run: async (c, a) => (await workspaces()).rename(c, a)
    }),
    command({
      name: 'annotate|report-metadata',
      usage: '<ws> --source ID [--token K=V] [--clear-token K] [--seq N] [--ttl-ms N]',
      takes: 1,
      flags: annotating,
      run: async (c, a) => (await workspaces()).annotate(c, a)
    })
  ]
}

const TAB: Group = {
  name: 'tab|tabs',
  compact: true,
  commands: [
    command({ name: '[list|ls]', usage: '[--workspace WS]', flags: { workspace: 'text' }, run: async (c, a) => (await workspaces()).listTabs(c, a) }),
    command({
      name: 'create|new',
      usage: '[--workspace WS] [--cwd PATH] [--name TEXT] [--focus]',
      flags: { workspace: 'text', ...creating },
      also: { '--label': 'name' },
      run: async (c, a) => (await workspaces()).createTab(c, a)
    }),
    command({ name: 'get|show', usage: '<tab>', takes: 1, run: async (c, a) => (await workspaces()).actOnTab(c, a, 'get') }),
    command({ name: 'focus', usage: '<tab>', takes: 1, run: async (c, a) => (await workspaces()).actOnTab(c, a, 'focus') }),
    command({ name: 'close', usage: '<tab>', takes: 1, run: async (c, a) => (await workspaces()).actOnTab(c, a, 'close') }),
    command({
      name: 'rename',
      usage: '<tab> <name>|--clear',
      takes: [1, MANY],
      text: 1,
      flags: { clear: 'switch' },
      run: async (c, a) => (await workspaces()).renameTab(c, a)
    })
  ]
}

/** An agent about itself; also under `cosmo pane`, where the terminal may be named. */
const reportCommands = (term: string): Command[] => [
  command({
    name: 'report-agent',
    usage: `${term}--source ID --agent NAME --state idle|working|blocked|unknown [--message TEXT] [--session ID] [--seq N]`,
    takes: [0, 1],
    flags: { ...reporting, state: 'text', message: 'text', session: 'text' },
    also: { ...byPane, '--agent-session-id': 'session' },
    run: async (c, a) => (await reports()).report(c, a)
  }),
  command({
    name: 'report-agent-session',
    usage: `${term}--source ID --agent NAME --session ID [--seq N]`,
    takes: [0, 1],
    flags: { ...reporting, session: 'text' },
    also: { ...byPane, '--agent-session-id': 'session' },
    run: async (c, a) => (await reports()).reportSession(c, a)
  }),
  command({
    name: 'release-agent',
    usage: `${term}--source ID --agent NAME [--seq N]`,
    about: term ? undefined : 'an agent reports its own state to this terminal',
    takes: [0, 1],
    flags: reporting,
    also: byPane,
    run: async (c, a) => (await reports()).release(c, a)
  })
]

const PANE: Group = {
  name: 'pane|panes',
  compact: true,
  commands: [
    command({ name: '[list|ls]', usage: '[--workspace WS]', flags: { workspace: 'text' }, run: async (c, a) => (await panes()).list(c, a) }),
    command({ name: 'current', flags: named, also: byPane, run: async (c, a) => (await panes()).current(c, a) }),
    command({ name: 'get|show', usage: '<term>', takes: [0, 1], flags: named, also: byPane, run: async (c, a) => (await panes()).get(c, a) }),
    command({ name: 'layout', usage: HERE, flags: named, also: byPane, run: async (c, a) => (await panes()).geometry(c, a, 'layout') }),
    command({ name: 'edges', flags: named, also: byPane, run: async (c, a) => (await panes()).geometry(c, a, 'edges') }),
    command({ name: 'geometry', flags: named, also: byPane, run: async (c, a) => (await panes()).geometry(c, a) }),
    command({
      name: 'neighbor',
      usage: '--direction left|right|up|down',
      flags: { ...named, direction: 'text' },
      also: byPane,
      run: async (c, a) => (await panes()).neighbor(c, a)
    }),
    command({
      name: 'focus',
      usage: '<term> | --direction D',
      takes: [0, 1],
      flags: { ...named, direction: 'text' },
      also: byPane,
      run: async (c, a) => (await panes()).focus(c, a)
    }),
    command({
      name: 'split',
      usage: '[<term>] [--direction right|down] [--ratio F] [--cwd PATH] [--focus]',
      takes: [0, 1],
      flags: { ...named, direction: 'text', ratio: 'number', cwd: 'text', focus: 'switch' },
      also: byPane,
      run: async (c, a) => (await panes()).split(c, a)
    }),
    command({
      name: 'resize',
      usage: '--direction D [--amount F]',
      flags: { ...named, direction: 'text', amount: 'number' },
      also: byPane,
      run: async (c, a) => (await panes()).resize(c, a)
    }),
    command({
      name: 'swap',
      usage: '--direction D | <term> --with <term>',
      takes: [0, 1],
      flags: { ...named, direction: 'text', with: 'text' },
      also: { ...byPane, '--source-pane': 'pane', '--target-pane': 'with' },
      run: async (c, a) => (await panes()).swap(c, a)
    }),
    command({
      name: 'rename',
      usage: '<term> <name>|--clear',
      takes: [1, MANY],
      text: 1,
      flags: { clear: 'switch' },
      run: async (c, a) => (await panes()).rename(c, a)
    }),
    command({ name: 'close', usage: '<term>', takes: 1, run: async (c, a) => (await panes()).close(c, a) }),
    command({
      name: 'read',
      usage: `<term> ${READING}`,
      takes: [0, 1],
      flags: { ...named, ...reading },
      also: byPane,
      run: async (c, a) => (await panes()).read(c, a)
    }),
    command({ name: 'send-text', usage: '<term> <text>', takes: [1, MANY], text: 1, run: async (c, a) => (await panes()).sendText(c, a) }),
    command({ name: 'send-keys', usage: '<term> <key>…', takes: [2, MANY], text: 1, run: async (c, a) => (await panes()).sendKeys(c, a) }),
    command({ name: 'run', usage: '<term> <command>', takes: [2, MANY], text: 1, run: async (c, a) => (await panes()).run(c, a) }),
    command({
      name: 'wait-output|wait',
      usage: '<term> (--match TEXT | --regex RE) [--source visible|recent] [--lines N] [--timeout MS]',
      takes: 1,
      flags: { match: 'text', regex: 'text', source: 'text', lines: 'count', timeout: 'count' },
      run: async (c, a) => (await panes()).waitOutput(c, a)
    }),
    command({
      name: 'annotate|report-metadata',
      usage:
        '<term> --source ID [--agent KIND] [--title T | --clear-title] [--agent-label T | --clear-agent-label] ' +
        '[--status-text STATUS=TEXT] [--clear-status-text] [--token K=V] [--clear-token K] [--seq N] [--ttl-ms N]',
      takes: 1,
      flags: {
        ...annotating,
        agent: 'text',
        title: 'text',
        clearTitle: 'switch',
        agentLabel: 'text',
        clearAgentLabel: 'switch',
        statusText: 'list',
        clearStatusText: 'switch'
      },
      also: {
        '--display-agent': 'agentLabel',
        '--clear-display-agent': 'clearAgentLabel',
        '--state-label': 'statusText',
        '--clear-state-labels': 'clearStatusText'
      },
      run: async (c, a) => (await panes()).annotate(c, a)
    }),
    ...reportCommands('[<term>] ').map((it) => ({ ...it, internal: true }))
  ]
}

/** `cosmo agent` for scripts; `read` and `wait` are in the section above. */
const AGENT: Group = {
  name: 'agent|agents',
  compact: true,
  about:
    `<agent>: a name, ws1.agent1 or a session id. Scripts also have: read <agent> ${READING} ` +
    'and wait <agent> [--until idle|working|blocked|done|unknown]… [--timeout MS]',
  commands: [
    command({
      name: 'start',
      usage: '<name> --kind KIND [--pane TERM] [--cwd PATH] [--prompt TEXT] [--team NAME] [--timeout MS] [-- ARGS…]',
      takes: 1,
      tail: true,
      flags: { kind: 'text', name: 'text', pane: 'text', cwd: 'text', prompt: 'text', team: 'text', timeout: 'count' },
      also: byPane,
      run: async (c, a) => (await agents()).start(c, a)
    }),
    command({ name: 'get', usage: '<agent>', takes: 1, run: async (c, a) => (await agents()).get(c, a) }),
    command({
      name: 'rename',
      usage: '<agent> <name>|--clear',
      takes: [1, 2],
      flags: { clear: 'switch' },
      run: async (c, a) => (await agents()).rename(c, a)
    }),
    command({
      name: 'prompt',
      usage: '<agent> <text> [--wait] [--until STATUS]… [--timeout MS]',
      takes: [2, MANY],
      text: 1,
      flags: { wait: 'switch', until: 'list', timeout: 'count' },
      run: async (c, a) => (await agents()).prompt(c, a)
    }),
    command({ name: 'send-keys', usage: '<agent> <key>…', takes: [2, MANY], text: 1, run: async (c, a) => (await agents()).sendKeys(c, a) }),
    command({
      name: 'explain',
      usage: '<agent> [--verbose] | --file PATH --agent LABEL',
      takes: [0, 1],
      flags: { file: 'text', agent: 'text', verbose: 'switch' },
      run: async (c, a) => (await agents()).explain(c, a)
    }),
    command({
      name: 'manifests|rules',
      usage: '[--reload]   (screen rules: <config>/screen-rules)',
      flags: { reload: 'switch' },
      run: async (c, a) => (await agents()).manifests(c, a)
    })
  ]
}

/** What scripts drive the running app with. */
export const CONTROL: Section = {
  title: 'CONTROL API',
  about:
    '(one JSON answer line, `.result.…`; reads print text; handles: workspace ws1,\n' +
    "tab ws1.tab1, terminal ws1.term1, an agent's terminal ws1.agent1; the app also listens on\n" +
    'COSMO_SOCKET_PATH; `cosmo api schema` lists the methods)',
  groups: [
    WORKSPACE,
    TAB,
    PANE,
    AGENT,
    { name: '', commands: reportCommands('') },
    {
      name: 'integration|integrations',
      about: 'hooks that make pi, opencode, kilo, kimi, grok report their state',
      compact: true,
      commands: [
        command({
          name: '[status|list|ls]',
          usage: '[<agent>] [--outdated-only]',
          takes: [0, 1],
          flags: { outdatedOnly: 'switch' },
          run: async (c, a) => (await integrations()).status(c, a)
        }),
        command({ name: 'install|update', usage: '<agent>', takes: 1, run: async (c, a) => (await integrations()).install(c, a) }),
        command({ name: 'uninstall|remove', usage: '<agent>', takes: 1, run: async (c, a) => (await integrations()).uninstall(c, a) })
      ]
    },
    {
      name: 'layout',
      compact: true,
      commands: [
        command({
          name: 'export|get',
          usage: '[--tab TAB | --pane TERM]',
          flags: { ...named, tab: 'text' },
          also: byPane,
          run: async (c, a) => (await layouts()).export_(c, a)
        }),
        command({
          name: 'apply',
          usage: '<file.json|-> [--workspace WS] [--tab TAB] [--focus]',
          takes: 1,
          flags: { workspace: 'text', tab: 'text', focus: 'switch' },
          run: async (c, a) => (await layouts()).apply(c, a)
        }),
        command({
          name: 'set-ratio|ratio',
          usage: '<tab> [--path 0.1 | --split 0 --divider 1] --ratio F',
          takes: 1,
          flags: { path: 'text', split: 'text', divider: 'count', ratio: 'number' },
          run: async (c, a) => (await layouts()).setRatio(c, a)
        })
      ]
    },
    {
      name: 'events',
      commands: [
        command({
          name: 'subscribe',
          usage: '[EVENT ...] [--pane TERM] [--status S] [--count N]',
          about:
            'events: workspace.opened|closed|activated|renamed tab.opened|closed|activated|renamed terminal.opened|closed|exited|activated ' +
            'agent.appeared|left|status layout.changed (default: all)',
          takes: [0, MANY],
          flags: { pane: 'text', status: 'text', count: 'count' },
          also: { ...byPane, '--agent-status': 'status' },
          run: async (c, a) => (await windows()).subscribe(c, a)
        })
      ]
    },
    { name: 'session', commands: [command({ name: 'snapshot', run: async (c) => (await windows()).snapshot(c) })] },
    {
      name: 'app',
      about:
        'pages: home board activity history automations | diagrams screens contracts [<key>] | code [<file>] | ' +
        'changes commits pulls issues ci | terminals browser',
      compact: true,
      commands: [
        command({ name: '[status]', run: async (c) => (await windows()).status(c) }),
        command({ name: 'ls|tree', run: async (c) => (await windows()).tree(c) }),
        command({ name: 'commands', run: async (c) => (await windows()).commands(c) }),
        command({
          name: 'show',
          usage: '<page> [<item>]',
          takes: [1, 2],
          run: async (c, a) => (await windows()).show(c, a)
        }),
        command({ name: 'shot', usage: '[file.png]', takes: [0, 1], run: async (c, a) => (await windows()).shot(c, a) }),
        command({
          name: 'do',
          usage: '<method> [--arg value ... | JSON]',
          takes: [1, MANY],
          raw: true,
          run: async (c, a) => (await windows()).do_(c, a)
        })
      ]
    },
    {
      name: '',
      commands: [
        command({
          name: 'completion|completions',
          usage: 'bash|zsh|fish|powershell|elvish',
          takes: 1,
          run: async (c, a) => (await import('../completion')).completion(c, a)
        })
      ]
    }
  ]
}
