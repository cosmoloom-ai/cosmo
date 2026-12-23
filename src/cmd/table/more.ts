import { command, Help, MANY, type Group, type Section } from '../command'
import { BROWSER } from './browser'

const automations = () => import('../automations')
const worktrees = () => import('../worktrees')
const cleanup = () => import('../cleanup')
const sparse = () => import('../sparse')
const computer = () => import('../computer')
const linear = () => import('../linear')

const byId = { id: 'text' } as const
const automation = {
  id: 'text',
  name: 'text',
  prompt: 'text',
  trigger: 'text',
  time: 'text',
  day: 'text',
  timezone: 'text',
  agent: 'text',
  model: 'text',
  workspace: 'text',
  worktree: 'text',
  newWorktree: 'switch',
  precheck: 'text',
  precheckTimeout: 'count',
  reuseSession: 'switch',
  freshSession: 'switch',
  extraAgentArgs: 'text',
  missedRunGraceMinutes: 'count',
  enabled: 'switch',
  disabled: 'switch'
} as const
const spelled = { '--schedule': 'trigger', '--provider': 'agent', '--repo': 'workspace' } as const

export const AUTOMATIONS: Section = {
  title: 'SCHEDULED AUTOMATIONS (the app runs them while it is open)',
  groups: [
    {
      name: 'automation|automations',
      compact: true,
      commands: [
        command({ name: '[list|ls]', run: async (c) => (await automations()).list(c) }),
        command({ name: 'show', usage: '<id>', takes: [0, 1], flags: byId, run: async (c, a) => (await automations()).show(c, a) }),
        command({
          name: 'history|runs',
          usage: '<id> [--limit N]',
          takes: [0, 1],
          flags: { ...byId, limit: 'count' },
          run: async (c, a) => (await automations()).history(c, a)
        }),
        command({
          name: 'add|create|new',
          usage:
            '--name NAME --prompt TEXT [--trigger hourly|daily|weekdays|weekly|CRON|RRULE] [--time HH:MM] [--day 0-6|mon…] [--timezone ZONE] ' +
            '[--agent ID] [--model ID] [--workspace PATH] [--worktree PATH | --new-worktree] [--precheck CMD] [--precheck-timeout SECS] ' +
            '[--reuse-session] [--extra-agent-args=ARGS] [--missed-run-grace-minutes N] [--disabled]',
          flags: automation,
          also: spelled,
          run: async (c, a) => (await automations()).add(c, a)
        }),
        command({
          name: 'edit|update',
          usage: '<id> [the same flags] [--enabled | --disabled] [--fresh-session]',
          takes: [0, 1],
          flags: automation,
          also: spelled,
          run: async (c, a) => (await automations()).edit(c, a)
        }),
        command({ name: 'rm|remove|delete', usage: '<id>', takes: [0, 1], flags: byId, run: async (c, a) => (await automations()).remove(c, a) }),
        command({ name: 'enable', usage: '<id>', takes: [0, 1], flags: byId, run: async (c, a) => (await automations()).setEnabled(c, a, true) }),
        command({ name: 'disable', usage: '<id>', takes: [0, 1], flags: byId, run: async (c, a) => (await automations()).setEnabled(c, a, false) })
      ]
    },
    {
      name: 'automation|automations',
      commands: [
        command({
          name: 'run',
          usage: '<id>',
          about: 'run now in the open app (skips the precheck)',
          takes: [0, 1],
          flags: byId,
          run: async (c, a) => (await automations()).run(c, a)
        })
      ]
    }
  ]
}

const inWorktree = { worktree: 'text' } as const
const issue = { current: 'switch' } as const
const element = { app: 'text', windowId: 'integer', windowIndex: 'count', elementIndex: 'count', fullTree: 'switch', noScreenshot: 'switch' } as const

/** Every computer use command takes the same flags; the app says what is missing. */
const using = (name: string, usage?: string, about?: string) =>
  command({
    name,
    usage,
    about,
    flags: {
      ...element,
      x: 'integer',
      y: 'integer',
      text: 'text',
      textStdin: 'switch',
      value: 'text',
      valueStdin: 'switch',
      key: 'text',
      direction: 'text',
      pages: 'count',
      action: 'text',
      query: 'text',
      maxElements: 'count',
      restoreWindow: 'switch',
      allowSystemShortcut: 'switch',
      timeout: 'count',
      enabled: 'text',
      windowTitle: 'text'
    },
    run: async (c, a) => (await computer()).computer(c, name, a)
  })

const COMPUTER: Group = {
  name: 'computer',
  commands: [
    command({
      name: '[help]',
      internal: true,
      run: () => {
        throw new Help([COMPUTER])
      }
    }),
    using('permissions', undefined, 'what this computer allows'),
    using('capabilities', undefined, 'what this computer supports'),
    using('list-apps', undefined, 'running apps with windows'),
    using('list-windows', '--app APP', "an app's windows (ids for --window-id)"),
    using(
      'get-app-state',
      '--app APP [--window-id ID | --window-index N] [--element-index N] [--query TEXT] [--max-elements N] [--no-screenshot]',
      'accessibility tree (+ screenshot path)'
    ),
    using('click', '--app APP --element-index N | --x X --y Y [--restore-window]'),
    using('set-value', '--app APP --element-index N --value TEXT | --value-stdin'),
    using('type-text', '--app APP [--element-index N] --text TEXT | --text-stdin'),
    using('press-key', '--app APP --key Return|Ctrl+S [--allow-system-shortcut]'),
    using('hotkey', '--app APP --key Ctrl+S [--allow-system-shortcut]'),
    using('scroll', '--app APP --element-index N --direction up|down|left|right [--pages N]'),
    using('perform-secondary-action', '--app APP --element-index N --action Toggle|Expand|…'),
    using('wait', '--app APP --text TEXT | --enabled TEXT | --window-title TEXT [--timeout MS]')
  ]
}

const device = { device: 'text' } as const

const EMULATOR: Group = {
  name: 'emulator',
  commands: [
    command({
      name: '[list]',
      about: 'Android emulators/devices (adb), iOS Simulators (macOS)',
      flags: device,
      run: async (c, a) => (await computer()).devices(c, a)
    }),
    command({
      name: 'attach',
      usage: '<id-or-name>',
      about: 'attach one to this worktree (the app shows its screen)',
      takes: [1, MANY],
      run: async (c, a) => (await computer()).act(c, 'attach', { ...a, device: null }, ['device'])
    }),
    command({
      name: 'start',
      usage: '<id-or-name>',
      about: 'start an emulator or simulator of the list',
      takes: [1, MANY],
      run: async (c, a) => (await computer()).act(c, 'start', { ...a, device: null }, ['device'])
    }),
    command({ name: 'detach', flags: device, run: async (c, a) => (await computer()).act(c, 'detach', a) }),
    command({
      name: 'tap',
      usage: '<x> <y>',
      about: 'normalized 0–1 coordinates',
      takes: 2,
      flags: device,
      run: async (c, a) => (await computer()).touch(c, 'tap', a, ['x', 'y'])
    }),
    command({
      name: 'swipe',
      usage: '<x1> <y1> <x2> <y2> [--duration MS]',
      takes: 4,
      flags: { ...device, duration: 'count' },
      run: async (c, a) => (await computer()).touch(c, 'swipe', a, ['x1', 'y1', 'x2', 'y2'])
    }),
    command({
      name: 'gesture',
      usage: "'<json points>'",
      about: '[{"type":"begin","x":0.5,"y":0.8},…,{"type":"end",…}]',
      takes: 1,
      flags: device,
      run: async (c, a) => (await computer()).act(c, 'gesture', a, ['points'])
    }),
    command({
      name: 'type',
      usage: '<text>',
      takes: [1, MANY],
      text: 0,
      flags: device,
      run: async (c, a) => (await computer()).act(c, 'type', a, ['text'])
    }),
    command({
      name: 'key',
      usage: 'home|back|enter|delete|tab|menu|power|volume_up|volume_down|app_switch',
      takes: 1,
      flags: device,
      run: async (c, a) => (await computer()).act(c, 'key', a, ['key'])
    }),
    command({
      name: 'rotate',
      usage: 'portrait|landscape_left|landscape_right|portrait_upside_down',
      takes: 1,
      flags: device,
      run: async (c, a) => (await computer()).act(c, 'rotate', a, ['orientation'])
    }),
    command({ name: 'screenshot', about: 'saves a PNG, prints its path', flags: device, run: async (c, a) => (await computer()).screenshot(c, a) }),
    command({ name: 'kill', about: 'shut the emulator down', flags: device, run: async (c, a) => (await computer()).act(c, 'kill', a) })
  ]
}

const LINEAR: Group = {
  name: 'linear',
  commands: [
    command({
      name: 'connect',
      about: 'save a personal API token (verified first) in the OS keychain: printf %s "$LINEAR_API_KEY" | cosmo linear connect',
      run: async (c) => (await linear()).connect(c)
    }),
    command({
      name: 'list|list-issues',
      usage: '[--filter assigned|created|open|completed] [--team KEY] [--limit N]',
      flags: { filter: 'text', team: 'text', limit: 'count' },
      run: async (c, a) => (await linear()).list(c, a)
    }),
    command({
      name: 'search',
      usage: '<text> [--limit N]',
      takes: [1, MANY],
      text: 0,
      flags: { limit: 'count' },
      run: async (c, a) => (await linear()).search(c, a)
    }),
    command({
      name: 'issue|show',
      usage: '<ID|--current>',
      about: 'an issue with its description and comments',
      takes: [0, 1],
      flags: issue,
      run: async (c, a) => (await linear()).show(c, a)
    }),
    command({ name: 'team|teams [list]', run: async (c) => (await linear()).teams(c) }),
    command({ name: 'team|teams states', usage: '--team KEY', flags: { team: 'text' }, run: async (c, a) => (await linear()).states(c, a) }),
    command({ name: 'team|teams members', usage: '--team KEY', flags: { team: 'text' }, run: async (c, a) => (await linear()).members(c, a) }),
    command({
      name: 'status set',
      usage: '<ID|--current> --to "In Progress"',
      takes: [0, 1],
      flags: { ...issue, to: 'text' },
      run: async (c, a) => (await linear()).setStatus(c, a)
    }),
    command({
      name: 'assignee set',
      usage: '<ID|--current> --me | --user NAME | --none',
      takes: [0, 1],
      flags: { ...issue, me: 'switch', user: 'text', none: 'switch' },
      run: async (c, a) => (await linear()).assign(c, a)
    }),
    command({
      name: 'priority set',
      usage: '<ID|--current> --to urgent|high|medium|low|none',
      takes: [0, 1],
      flags: { ...issue, to: 'text' },
      run: async (c, a) => (await linear()).setPriority(c, a)
    }),
    command({
      name: 'comment add',
      usage: '<ID|--current> --body TEXT',
      takes: [0, 1],
      flags: { ...issue, body: 'text' },
      run: async (c, a) => (await linear()).comment(c, a)
    }),
    command({
      name: 'create|save-issue',
      usage: '--team KEY --title TEXT [--description TEXT] [--priority P]',
      flags: { team: 'text', title: 'text', description: 'text', priority: 'text' },
      run: async (c, a) => (await linear()).create(c, a)
    }),
    command({
      name: 'branch',
      usage: '<ID|--current>',
      about: "Linear's suggested branch name for the issue",
      takes: [0, 1],
      flags: issue,
      run: async (c, a) => (await linear()).branch(c, a)
    })
  ]
}

/** What `cosmo help` adds to the text that `cosmo` alone prints. */
export const MORE: Section[] = [
  {
    title: 'WORKTREE CHECKPOINTS',
    groups: [
      {
        name: 'worktree|worktrees',
        commands: [
          command({
            name: '[current|show]',
            usage: '[--worktree active|PATH] [--json]',
            about: "this worktree's name, branch, comment and status",
            flags: inWorktree,
            run: async (c, a) => (await worktrees()).current(c, a)
          }),
          command({
            name: 'set',
            usage: '[--worktree active|PATH] [--comment TEXT] [--workspace-status todo|in-progress|in-review|completed|ID] [--name TEXT] [--json]',
            about: 'publish a checkpoint comment / card status (read `current` first)',
            flags: { ...inWorktree, comment: 'text', workspaceStatus: 'text', name: 'text' },
            also: { '--status': 'workspaceStatus' },
            run: async (c, a) => (await worktrees()).set(c, a)
          })
        ]
      }
    ]
  },
  {
    title: 'WORKSPACE CLEANUP',
    groups: [
      {
        name: 'workspace|workspaces',
        commands: [
          command({
            name: 'cleanup [preview]',
            usage: '[--json]',
            about: 'what the cleanup rules would delete or keep here, and why',
            run: async (c) => (await cleanup()).preview(c)
          }),
          command({
            name: 'cleanup report',
            usage: '[--json]',
            about: 'recent cleanup runs (removed, kept, failed, space reclaimed)',
            run: async (c) => (await cleanup()).report(c)
          }),
          command({ name: 'cleanup run', internal: true, run: async () => (await cleanup()).run() })
        ]
      }
    ]
  },
  {
    title: 'SPARSE CHECKOUT',
    groups: [
      {
        name: 'sparse',
        commands: [
          command({
            name: '[list|ls]',
            about: "the repository's sparse-checkout presets",
            flags: inWorktree,
            run: async (c, a) => (await sparse()).list(c, a)
          }),
          command({
            name: 'save|add',
            usage: 'NAME DIR... [--id ID]',
            about: 'save a preset (repository-relative folders)',
            takes: [2, MANY],
            flags: { ...inWorktree, id: 'text' },
            run: async (c, a) => (await sparse()).save(c, a)
          }),
          command({
            name: 'delete|rm',
            usage: 'ID|NAME',
            about: 'delete a preset',
            takes: 1,
            flags: inWorktree,
            run: async (c, a) => (await sparse()).remove(c, a)
          }),
          command({
            name: 'apply',
            usage: 'ID|NAME [--worktree PATH]',
            about: "check out only the preset's folders in a worktree",
            takes: 1,
            flags: inWorktree,
            run: async (c, a) => (await sparse()).apply(c, a)
          }),
          command({
            name: 'show',
            usage: '[--worktree PATH]',
            about: 'the folders a worktree checks out',
            flags: inWorktree,
            run: async (c, a) => (await sparse()).show(c, a)
          }),
          command({
            name: 'off|disable',
            usage: '[--worktree PATH]',
            about: 'check out everything again',
            flags: inWorktree,
            run: async (c, a) => (await sparse()).off(c, a)
          })
        ]
      }
    ]
  },
  BROWSER,
  {
    title: 'COMPUTER USE (add --json)',
    groups: [COMPUTER],
    after:
      '                     APP: a name of list-apps (notepad), pid:<n>; actions print the changed tree lines\n' +
      '                     (--full-tree for all). Only when the user turned on Allow computer use\n' +
      '                     for this session.'
  },
  {
    title: 'MOBILE EMULATOR (add --json)',
    groups: [EMULATOR],
    after: '                     --device <id-or-name> targets another device.'
  },
  { title: 'LINEAR (add --json)', groups: [LINEAR] }
]
