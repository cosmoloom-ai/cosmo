import { command, MANY, type Section } from '../command'

const messages = () => import('../messages')

/** Messages. */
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
          usage: '<session id or title|user|@group> "message"',
          about: 'groups: @all @idle @<agent> (@claude, @codex…) @worktree:<branch>',
          takes: [2, MANY],
          text: 1,
          run: async (c, a) => (await messages()).send(c, a)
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
        command({
          name: 'guide',
          usage: 'diagram [KIND] | screen | contract',
          about: 'how to make one that Cosmo shows in Diagrams & Screens',
          takes: [1, 2],
          run: async (c, a) => (await import('../guide')).guide(c, a)
        }),
        command({ name: 'status', usage: 'working|waiting', takes: [0, MANY], text: 0, run: async (c, a) => (await messages()).status(c, a) })
      ]
    }
  ]
}
