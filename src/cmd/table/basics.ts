import { command, MANY, type Section } from '../command'

const messages = () => import('../messages')
const tasks = () => import('../tasks')
const missions = () => import('../missions')
const skills = () => import('../skills')
const plugins = () => import('../plugins')

const placing = { global: 'switch', project: 'switch', dryRun: 'switch', force: 'switch' } as const
const taskText = { title: 'text', detail: 'text', detailFile: 'text', req: 'list', accept: 'list', needs: 'list' } as const

/** Messages, memory, tasks, skills and plugins. */
export const BASICS: Section = {
  title: 'USAGE',
  groups: [
    {
      name: '',
      commands: [
        command({
          name: 'ask',
          usage: '[--approval] [--wait] [--timeout SECS] "question"',
          takes: [1, MANY],
          text: 0,
          flags: { approval: 'switch', wait: 'switch', timeout: 'count' },
          run: async (c, a) => (await messages()).ask(c, a)
        }),
        command({
          name: 'send',
          usage: '<role|run-id|user|@group> "message"',
          about: 'groups: @all @idle @<agent> (@claude, @codex…) @worktree:<branch>',
          takes: [2, MANY],
          text: 1,
          run: async (c, a) => (await messages()).send(c, a)
        }),
        command({
          name: 'spawn',
          usage: '<role|agent id, e.g. claude, codex, kimi> "task"',
          takes: [2, MANY],
          text: 1,
          run: async (c, a) => (await messages()).spawn(c, a)
        }),
        command({
          name: 'wait',
          usage: '[--timeout SECS]',
          about: 'wait for messages addressed to this run',
          flags: { timeout: 'count' },
          run: async (c, a) => (await messages()).wait(c, a)
        }),
        command({ name: 'inbox', about: 'print unread messages, do not wait', run: async (c) => (await messages()).inbox(c) }),
        command({
          name: 'hook',
          usage: 'claude',
          about: "(Cosmo's Claude Code hook; reads the event on stdin)",
          takes: [0, 1],
          run: async (c, a) => (await import('../hook')).hook(c, a)
        }),
        command({ name: 'status', usage: 'working|waiting', takes: [0, MANY], text: 0, run: async (c, a) => (await messages()).status(c, a) }),
        command({
          name: 'done',
          usage: '[--failed] "summary"',
          about: 'the final report; --failed: the work could not be done, and the summary says why',
          takes: [1, MANY],
          text: 0,
          flags: { failed: 'switch' },
          run: async (c, a) => (await messages()).done(c, a)
        })
      ]
    },
    {
      name: 'memory',
      commands: [
        command({ name: 'add', usage: '<topic> "text"', takes: [2, MANY], text: 1, run: async (c, a) => (await import('../memory')).add(c, a) }),
        command({ name: 'list', run: async (c) => (await import('../memory')).list(c) })
      ]
    },
    {
      name: 'task|tasks',
      commands: [
        command({ name: 'list', about: 'tasks in .cosmo/tasks.json: id, status, title', run: async (c) => (await tasks()).list(c) }),
        command({
          name: 'add',
          usage: '"title" [--detail TEXT | --detail-file PATH|-] [--accept TEXT]… [--needs ID,ID] [--req R-001,R-002] [--main]',
          takes: [0, MANY],
          flags: { ...taskText, main: 'switch' },
          run: async (c, a) => (await tasks()).add(c, a)
        }),
        command({
          name: 'update',
          usage: '<id> [--title TEXT] [--detail TEXT | --detail-file PATH|-] [--accept TEXT]… [--needs ID] [--req R-003]',
          takes: 1,
          flags: taskText,
          run: async (c, a) => (await tasks()).update(c, a)
        }),
        command({ name: 'status', usage: '<id> todo|doing|review|done', takes: 2, run: async (c, a) => (await tasks()).setStatus(c, a) }),
        command({ name: 'done', usage: '<id>', takes: 1, run: async (c, a) => (await tasks()).done(c, a) })
      ]
    },
    {
      name: 'mission|missions',
      commands: [
        command({ name: '[list]', about: 'a goal that several agents reach step by step: id, state, steps done', run: async (c) => (await missions()).list(c) }),
        command({ name: 'show', usage: '<id>', about: 'its plan, and where each step is', takes: 1, run: async (c, a) => (await missions()).show(c, a) }),
        command({
          name: 'new|create',
          usage:
            '"goal" [--title TEXT] [--file PLAN.json|-] [--agent ID] [--model ID] [--effort LEVEL] [--permission plan|cli|auto|full] [--review user|agent|large|none] [--reviewer ID] [--parallel N] [--tokens N]',
          takes: [1, MANY],
          text: 0,
          flags: { title: 'text', file: 'text', agent: 'text', model: 'text', effort: 'text', permission: 'text', review: 'text', reviewer: 'text', parallel: 'count', tokens: 'count' },
          run: async (c, a) => (await missions()).create(c, a)
        }),
        command({
          name: 'plan',
          usage: '<id> [--file PLAN.json|-] | <id> --alone [--check "COMMAND"]…',
          about: 'hand in its steps; says what is wrong with them. --alone: one agent does all of it, and gets the goal as it is',
          takes: 1,
          flags: { file: 'text', alone: 'switch', check: 'list' },
          run: async (c, a) => (await missions()).plan(c, a)
        }),
        command({ name: 'start|resume', usage: '<id>', about: 'for the user: agents start on it, or go on', takes: 1, run: async (c, a) => (await missions()).start(c, a) }),
        command({
          name: 'run',
          usage: '<id> [--yes] [--unattended] [--trust] [--detach]',
          about: 'work on it here, without the app; --yes starts its plan as it is, --unattended ends when you are needed (exit code 3), --detach goes on without this terminal',
          takes: 1,
          flags: { yes: 'switch', unattended: 'switch', trust: 'switch', detach: 'switch' },
          run: async (c, a) => (await import('../mission_run')).run(c, a)
        }),
        command({ name: 'pause', usage: '<id>', takes: 1, run: async (c, a) => (await missions()).pause(c, a) }),
        command({ name: 'stop', usage: '<id>', about: 'end it; what was merged stays in its branch', takes: 1, run: async (c, a) => (await missions()).stop(c, a) }),
        command({ name: 'accept', usage: '<id> <step> [attempt]', about: 'merge work that waits for you', takes: [2, 3], run: async (c, a) => (await missions()).accept(c, a) }),
        command({ name: 'revise', usage: '<id> <step> "what to change"', takes: [3, MANY], text: 2, run: async (c, a) => (await missions()).revise(c, a) }),
        command({ name: 'retry', usage: '<id> <step> ["what to do differently"]', takes: [2, MANY], text: 2, run: async (c, a) => (await missions()).retry(c, a) }),
        command({ name: 'drop', usage: '<id> <step>', about: 'go on without a step', takes: 2, run: async (c, a) => (await missions()).drop(c, a) })
      ]
    },
    {
      name: 'skills|skill',
      commands: [
        command({ name: '[list]', about: "Cosmo's skills for this workspace (or the built-in ones)", run: async (c) => (await skills()).list(c) }),
        command({
          name: 'get|show',
          usage: '<name> [--reference NAME | --references | --full]',
          about: 'print a skill as this Cosmo version ships it',
          takes: 1,
          flags: { reference: 'text', references: 'switch', full: 'switch' },
          run: async (c, a) => (await skills()).get(c, a)
        }),
        command({
          name: 'off|disable',
          usage: '<name>… [--here]',
          about: 'agents hear no more of these skills, in every project or only in this one: each that is on costs a few tokens in every session',
          takes: [1, MANY],
          flags: { here: 'switch' },
          run: async (c, a) => (await skills()).setOn(c, a, false)
        }),
        command({ name: 'on|enable', usage: '<name>… [--here]', takes: [1, MANY], flags: { here: 'switch' }, run: async (c, a) => (await skills()).setOn(c, a, true) }),
        command({
          name: 'install',
          usage: '[--global | --project] [--dry-run] [--force]',
          about:
            "one copy in .agents/skills (Codex, OpenCode, Kimi, …), linked from .claude/skills, ~/.gemini/config/skills and other agents' " +
            'folders; --dry-run prints the plan; copies you changed are left alone unless --force (which backs them up first)',
          flags: placing,
          run: async (c, a) => (await skills()).place(c, 'install', a)
        }),
        command({
          name: 'update',
          usage: '[--global | --project] [--dry-run] [--force]',
          about: "refresh only locations that hold Cosmo's skills",
          flags: placing,
          run: async (c, a) => (await skills()).place(c, 'update', a)
        }),
        command({
          name: 'uninstall|remove',
          usage: '--global',
          about: 'remove the copies Cosmo placed on this computer',
          flags: { global: 'switch' },
          run: async (c, a) => (await skills()).uninstall(c, a)
        })
      ]
    },
    {
      name: 'plugin|plugins',
      commands: [
        command({
          name: 'install',
          usage: '<owner/repo[/subdir]> [--ref REF] [--yes]',
          about: 'install a plugin from GitHub for every project (shows the plugin and every command it runs first)',
          takes: 1,
          flags: { ref: 'text', yes: 'switch' },
          also: { '-y': 'yes' },
          run: async (c, a) => (await plugins()).install(c, a)
        }),
        command({ name: 'link', usage: '<path>', about: 'use a local plugin folder (for authoring)', takes: 1, run: async (c, a) => (await plugins()).link(c, a) }),
        command({ name: '[list|ls]', about: 'installed plugins, their source and hooks', run: async (c) => (await plugins()).list(c) }),
        command({
          name: 'update',
          usage: '[id…] [--yes]',
          about: 'fetch GitHub-installed plugins again',
          takes: [0, MANY],
          flags: { yes: 'switch' },
          also: { '-y': 'yes' },
          run: async (c, a) => (await plugins()).update(c, a)
        }),
        command({
          name: 'remove|uninstall|unlink',
          usage: '<id>',
          about: 'uninstall (config and state are kept)',
          takes: 1,
          run: async (c, a) => (await plugins()).remove(c, a)
        }),
        command({ name: 'enable', usage: '<id>', about: "an installed plugin or one of Cosmo's own, in every project", takes: 1, run: async (c, a) => (await plugins()).setEnabled(c, a, true) }),
        command({ name: 'disable', usage: '<id>', takes: 1, run: async (c, a) => (await plugins()).setEnabled(c, a, false) }),
        command({ name: 'config-dir', usage: '<id>', about: "print the plugin's config folder", takes: 1, run: async (c, a) => (await plugins()).configDir(c, a) }),
        command({
          name: 'log|logs',
          usage: '<id>',
          about: "the plugin's builds, startup hooks, hooks, actions, panes",
          takes: 1,
          run: async (c, a) => (await plugins()).log(c, a)
        }),
        command({
          name: 'catalog [status]',
          about: "Cosmo's own plugins: which catalog is in use",
          run: async (c) => (await plugins()).catalogStatus(c)
        }),
        command({
          name: 'catalog update',
          about: 'fetch a newer catalog from the cosmo-plugins repository',
          run: async (c) => (await plugins()).catalogUpdate(c)
        }),
        command({ name: 'catalog reset', about: 'go back to the built-in catalog', run: async (c) => (await plugins()).catalogReset(c) }),
        command({
          name: 'action|actions [list|ls]',
          usage: '[--plugin ID]',
          about: 'plugin actions by qualified id (plugin.id.action)',
          flags: { plugin: 'text' },
          run: async (c, a) => (await plugins()).actions(c, a)
        }),
        command({
          name: 'action|actions invoke|run',
          usage: '<plugin.id.action> [--plugin ID]',
          about: 'run an action here (context: this terminal)',
          takes: 1,
          flags: { plugin: 'text' },
          run: async (c, a) => (await plugins()).invoke(c, a)
        }),
        command({
          name: 'pane open',
          usage: '--plugin ID --entrypoint ID [--placement overlay|popup|split|tab|zoomed]',
          about: "open a plugin's terminal pane in the running app",
          flags: { plugin: 'text', entrypoint: 'text', placement: 'text' },
          run: async (c, a) => (await plugins()).openPane(c, a)
        }),
        command({
          name: 'pane exec',
          usage: '<plugin> <entrypoint>',
          takes: 2,
          internal: true,
          run: async (c, a) => (await plugins()).runPane(c, a)
        })
      ]
    }
  ],
  after:
    'Change tasks with `cosmo task`, not by writing .cosmo/tasks.json: it locks the\n' +
    "file, so the app and other agents never lose each other's changes."
}
