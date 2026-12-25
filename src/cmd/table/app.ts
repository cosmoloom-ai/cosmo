import { command, MANY, type Group, type Section } from '../command'

const terminals = () => import('../terminals')
const agents = () => import('../agents')
const tasks = () => import('../tasks')
const worktrees = () => import('../worktrees')
const repos = () => import('../repos')
const machines = () => import('../machines')
const mcp = () => import('../mcp')
const checks = () => import('../checks')
const settings = () => import('../settings')
const windows = () => import('../window')
const designs = () => import('../designs')

const reading = { source: 'text', lines: 'count', format: 'text', ansi: 'switch' } as const

const TERMINAL: Group = {
  name: 'terminal|terminals',
  compact: true,
  commands: [
    command({ name: '[list|ls]', run: async (c) => (await terminals()).list(c) }),
    command({ name: 'show', usage: '<id>', takes: 1, run: async (c, a) => (await terminals()).show(c, a) }),
    command({ name: 'read', usage: '<id> [--limit N]', takes: 1, flags: { limit: 'count' }, run: async (c, a) => (await terminals()).read(c, a) }),
    command({
      name: 'send',
      usage: '<id> <text> [--enter]',
      takes: [1, MANY],
      text: 1,
      flags: { enter: 'switch' },
      run: async (c, a) => (await terminals()).send(c, a)
    }),
    command({
      name: 'wait',
      usage: '<id> [--for idle|exit] [--quiet-ms N] [--timeout-ms N]',
      takes: 1,
      flags: { for: 'text', quietMs: 'count', timeoutMs: 'count' },
      run: async (c, a) => (await terminals()).wait(c, a)
    }),
    command({
      name: 'create|new',
      usage: '[--cwd PATH] [--focus]',
      flags: { cwd: 'text', focus: 'switch' },
      run: async (c, a) => (await terminals()).create(c, a)
    }),
    command({
      name: 'split',
      usage: '<id> [--direction right|down]',
      takes: 1,
      flags: { direction: 'text' },
      run: async (c, a) => (await terminals()).split(c, a)
    }),
    command({
      name: 'rename|set-title|set-pane-title',
      usage: '<id> <name>|--clear',
      takes: [1, MANY],
      text: 1,
      flags: { clear: 'switch' },
      run: async (c, a) => (await terminals()).rename(c, a)
    }),
    command({ name: 'focus|switch', usage: '<id>', takes: 1, run: async (c, a) => (await terminals()).focus(c, a) }),
    command({ name: 'close', usage: '<id>', takes: 1, run: async (c, a) => (await terminals()).close(c, a) })
  ]
}

const AGENT: Group = {
  name: 'agent|agents',
  compact: true,
  commands: [
    command({ name: 'installed', run: async (c) => (await agents()).installed(c) }),
    command({ name: '[list|ls]', run: async (c) => (await agents()).list(c) }),
    command({ name: 'show', usage: '<id>', takes: 1, run: async (c, a) => (await agents()).show(c, a) }),
    command({
      name: 'read',
      usage: '<id> [--limit N]',
      takes: 1,
      flags: { limit: 'count', ...reading },
      run: async (c, a) => (await agents()).read(c, a)
    }),
    command({ name: 'send', usage: '<id> <text>', takes: [2, MANY], text: 1, run: async (c, a) => (await agents()).send(c, a) }),
    command({
      name: 'wait',
      usage: '<id> [--for idle|done] [--timeout-ms N]',
      takes: 1,
      flags: { for: 'text', timeoutMs: 'count', until: 'list', timeout: 'count' },
      run: async (c, a) => (await agents()).wait(c, a)
    }),
    command({ name: 'focus', usage: '<id>', takes: 1, run: async (c, a) => (await agents()).focus(c, a) }),
    command({ name: 'stop', usage: '<id>', takes: 1, run: async (c, a) => (await agents()).stop(c, a) })
  ]
}

const MACHINE: Group = {
  name: 'machine|machines',
  compact: true,
  about: 'saved SSH machines and WSL distros',
  commands: [
    command({ name: '[list|ls]', run: async (c) => (await machines()).list(c) }),
    command({
      name: 'add',
      usage: '<ssh-target>|--wsl <distro> [--label TEXT]',
      takes: [0, 1],
      flags: { label: 'text', wsl: 'text' },
      run: async (c, a) => (await machines()).add(c, a)
    }),
    command({ name: 'rename', usage: '<machine> <label>', takes: 2, run: async (c, a) => (await machines()).rename(c, a) }),
    command({ name: 'enable', usage: '<machine>', takes: 1, run: async (c, a) => (await machines()).setEnabled(c, a, true) }),
    command({ name: 'disable', usage: '<machine>', takes: 1, run: async (c, a) => (await machines()).setEnabled(c, a, false) }),
    command({ name: 'remove|rm', usage: '<machine>', takes: 1, run: async (c, a) => (await machines()).remove(c, a) }),
    command({ name: 'status', usage: '[<machine>]', takes: [0, 1], run: async (c, a) => (await machines()).status(c, a) }),
    command({ name: 'hosts', run: async (c) => (await machines()).hosts(c) }),
    command({ name: 'wsl', run: async (c) => (await machines()).distros(c) }),
    command({ name: 'ports', usage: '<machine>', takes: 1, run: async (c, a) => (await machines()).ports(c, a) }),
    command({
      name: 'forward',
      usage: '<machine> <port> [--local PORT]',
      takes: 2,
      flags: { local: 'count' },
      run: async (c, a) => (await machines()).forward(c, a)
    }),
    command({ name: 'unforward', usage: '<machine> <local-port>', takes: 2, run: async (c, a) => (await machines()).unforward(c, a) })
  ]
}

const where = { agent: 'text', workspace: 'text' } as const
const WHERE = '<name> [--agent ID] [--workspace PATH]'

const MCP: Group = {
  name: 'mcp',
  about: "this computer's MCP servers, handed to new agent sessions",
  compact: true,
  commands: [
    command({ name: '[list|ls]', run: async (c) => (await mcp()).list(c) }),
    command({
      name: 'add',
      usage: '<name> <url> [--header "Name: value"]… | <name> [--env KEY=VALUE]… -- <command> [args…] | --paste TEXT',
      takes: [0, 2],
      tail: true,
      flags: { header: 'list', env: 'list', paste: 'text' },
      also: { '-H': 'header', '-e': 'env' },
      run: async (c, a) => (await mcp()).add(c, a)
    }),
    command({ name: 'rm|remove', usage: '<name>', takes: 1, run: async (c, a) => (await mcp()).remove(c, a) }),
    command({ name: 'enable', usage: WHERE, takes: 1, flags: where, run: async (c, a) => (await mcp()).setEnabled(c, a, true) }),
    command({ name: 'disable', usage: WHERE, takes: 1, flags: where, run: async (c, a) => (await mcp()).setEnabled(c, a, false) }),
    command({ name: 'import', usage: '[<name>]', takes: [0, 1], run: async (c, a) => (await mcp()).import_(c, a) }),
    command({ name: 'run', usage: '<id>', takes: 1, internal: true, run: async (c, a) => (await mcp()).run(c, a) })
  ]
}

const MCP_SERVE: Group = {
  name: 'mcp',
  commands: [
    command({
      name: 'serve',
      usage: '[--workspace PATH] [--access full|plan]',
      about:
        "Cosmo's own MCP server (stdio): work for other agents, diagrams, screens, the browser and every command here as tools; " +
        'every agent session Cosmo starts gets it (`plan`: only what changes nothing)',
      flags: { workspace: 'text', run: 'text', noTasks: 'switch', leads: 'switch', noProject: 'switch', access: 'text' },
      run: async (c, a) => (await mcp()).serve(c, a)
    })
  ]
}

const TASK: Group = {
  name: 'task|tasks',
  commands: [
    command({
      name: 'start',
      usage: '"task" [--title TEXT] [--to MEMBER] [--agent ID] [--model ID] [--effort LEVEL] [--worktree] [--after ID,…]',
      about: 'hand work to another agent; its answer comes to you by itself',
      takes: [1, MANY],
      text: 0,
      flags: { title: 'text', to: 'text', agent: 'text', model: 'text', effort: 'text', worktree: 'switch', after: 'text' },
      run: async (c, a) => (await tasks()).start(c, a)
    }),
    command({ name: '[list|ls]', about: 'what you handed over', run: async (c) => (await tasks()).list(c) }),
    command({ name: 'read', usage: '<id>', about: 'where it is, and its answer', takes: 1, run: async (c, a) => (await tasks()).read(c, a) }),
    command({ name: 'send', usage: '<id> "message"', takes: [2, MANY], text: 1, run: async (c, a) => (await tasks()).send(c, a) }),
    command({ name: 'stop', usage: '<id>', takes: 1, run: async (c, a) => (await tasks()).stop(c, a) })
  ]
}

const DESIGNS: Group[] = [
  {
    name: 'diagram|diagrams',
    compact: true,
    about: 'what Diagrams & Screens shows; `cosmo app show diagrams <key>` puts one on screen',
    commands: [
      command({ name: '[list|ls]', run: async (c) => (await designs()).listDiagrams(c) }),
      command({ name: 'show', usage: '<key>', takes: 1, run: async (c, a) => (await designs()).showDiagram(c, a) }),
      command({ name: 'rm|remove', usage: '<key>', takes: 1, run: async (c, a) => (await designs()).removeDiagram(c, a) })
    ]
  },
  {
    name: 'screen|screens',
    compact: true,
    commands: [
      command({ name: '[list|ls]', run: async (c) => (await designs()).listScreens(c) }),
      command({ name: 'rm|remove', usage: '<name>', takes: 1, run: async (c, a) => (await designs()).removeScreen(c, a) })
    ]
  },
  { name: 'contract|contracts', compact: true, commands: [command({ name: '[list|ls]', run: async (c) => (await designs()).listContracts(c) })] },
  {
    name: '',
    commands: [
      command({
        name: 'auto-update',
        usage: '[diagrams|screens|contracts on|off]',
        about: 'what of these follows the code of this project by itself: after a change an agent corrects it, which costs tokens',
        takes: [0, 2],
        run: async (c, a) => (await designs()).autoUpdate(c, a)
      }),
      command({
        name: 'follow',
        usage: '[<pull request> on|off]',
        about: 'an agent repairs failed checks and review comments of this pull request, 3 times at most, and Cosmo pushes it; merging stays with the user',
        takes: [0, 2],
        run: async (c, a) => (await import('../follow')).follow(c, a)
      })
    ]
  }
]

/** The workspace's own things, and what needs the running app. */
export const APP: Section = {
  title: 'WORKSPACE AND APP (add --json for JSON output)',
  groups: [
    TERMINAL,
    AGENT,
    TASK,
    {
      name: 'worktree|worktrees',
      compact: true,
      commands: [
        command({ name: 'list|ls|ps', run: async (c) => (await worktrees()).list(c) }),
        command({
          name: 'create|new',
          usage: '<branch> [--base REF] [--setup run|skip]',
          takes: 1,
          flags: { base: 'text', setup: 'text' },
          also: { '--base-branch': 'base' },
          run: async (c, a) => (await worktrees()).create(c, a)
        }),
        command({
          name: 'rm|remove',
          usage: '<branch|path> [--force] [--delete-branch]',
          takes: 1,
          flags: { force: 'switch', deleteBranch: 'switch' },
          run: async (c, a) => (await worktrees()).remove(c, a)
        })
      ]
    },
    {
      name: 'repo|repos',
      compact: true,
      commands: [
        command({ name: '[list|ls]', run: async (c) => (await repos()).list(c) }),
        command({ name: 'add|open', usage: '<path>', takes: 1, run: async (c, a) => (await repos()).add(c, a) }),
        command({ name: 'show', usage: '[path]', takes: [0, 1], run: async (c, a) => (await repos()).show(c, a) })
      ]
    },
    {
      name: 'file',
      compact: true,
      commands: [
        command({
          name: 'open',
          usage: '<path> [--line N] [--focus]',
          takes: 1,
          flags: { line: 'count', column: 'count', focus: 'switch' },
          run: async (c, a) => (await repos()).openFile(c, a)
        }),
        command({ name: 'diff', usage: '<path>', takes: 1, run: async (c, a) => (await repos()).diffFile(c, a) })
      ]
    },
    {
      name: 'notification|notify',
      commands: [
        command({
          name: 'show',
          usage: '<title> [--body TEXT] [--sound none|done|request]',
          takes: [1, MANY],
          text: 0,
          flags: { body: 'text', sound: 'text' },
          run: async (c, a) => (await windows()).notify(c, a)
        })
      ]
    },
    {
      name: '',
      commands: [
        command({
          name: 'ports|port',
          usage: '[--all]',
          about: "listening ports of this workspace's processes",
          flags: { all: 'switch' },
          run: async (c, a) => (await checks()).ports(c, a)
        }),
        command({ name: 'doctor', about: 'check git, gh, agent CLIs, the remote and setup', run: async (c) => (await checks()).doctor(c) })
      ]
    },
    ...DESIGNS,
    MACHINE,
    MCP,
    MCP_SERVE,
    {
      name: '',
      commands: [
        command({
          name: 'search',
          usage: '<query> [--agent NAME] [--since 7d|24h|N] [--folder PATH] [--limit N]',
          about: 'find what was said in past conversations with agents, in Cosmo or not',
          takes: [1, MANY],
          text: 0,
          flags: { agent: 'text', since: 'text', folder: 'text', limit: 'count' },
          run: async (c, a) => (await checks()).search(c, a)
        }),
        command({
          name: 'usage',
          usage: '[--days N] [--project]',
          about: 'tokens the agents used, on this computer or in this project, what they cost, and how much of the limits is left',
          flags: { days: 'count', project: 'switch' },
          run: async (c, a) => (await import('../usage')).usage(c, a)
        }),
        command({
          name: 'database',
          usage: '[<table>] [--find TEXT] [--from N] [--limit N] [--file NAME]',
          about: 'what Cosmo keeps about this project: its databases with their tables, or the rows of a table',
          takes: [0, 1],
          flags: { find: 'text', from: 'count', limit: 'count', file: 'text' },
          run: async (c, a) => (await import('../databases')).database(c, a)
        })
      ]
    },
    {
      name: 'config',
      compact: true,
      commands: [
        command({ name: 'reload', run: async (c) => (await settings()).reload(c) }),
        command({ name: '[path]', run: async (c) => (await settings()).showPath(c) }),
        command({ name: 'defaults', run: async (c) => (await settings()).defaults(c) }),
        command({ name: 'check', run: async (c) => (await settings()).check(c) })
      ]
    },
    {
      name: 'keys',
      about: 'keybindings.json (reset keeps a .bak copy)',
      compact: true,
      commands: [
        command({ name: '[path]', run: async (c) => (await settings()).showKeysPath(c) }),
        command({ name: 'reset', run: async (c) => (await settings()).resetKeys(c) })
      ]
    },
    {
      name: 'window',
      commands: [
        command({
          name: 'title',
          usage: '[TEXT]',
          about: 'override the window title (no text: back to the template)',
          takes: [0, MANY],
          text: 0,
          run: async (c, a) => (await windows()).title(c, a)
        })
      ]
    },
    {
      name: 'api',
      compact: true,
      commands: [
        command({
          name: 'schema',
          usage: '[--json] [--output PATH]',
          flags: { output: 'text' },
          run: async (c, a) => (await settings()).schema(c, a)
        }),
        command({ name: 'snapshot', run: async (c) => (await windows()).snapshot(c) })
      ]
    }
  ],
  after: '  cosmo --machine <id|label> <command…>\n                                     run a cosmo command on a saved machine (needs `cosmo` there)'
}
