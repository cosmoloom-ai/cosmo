import type { Session } from './session'
import { flag, required, text, texts, tool } from './tool'

/** Work for other agents. The app starts and follows them: these are calls of its control API. */

const ask = (session: Session, method: string, args: Record<string, unknown>): Promise<unknown> => session.app(`task.${method}`, { ...args, from: session.run })

const id = required(text('the id delegate_task gave'))

export const DELEGATE = 'delegate_task'

export const TASK_TOOLS = [
  tool({
    name: DELEGATE,
    description:
      'Hand a part of the work to another agent, which does it beside you in a session of its own that the user sees. To divide work use this, not a subagent tool of your own. Worth it for large work with parts that do not depend on each other, or when the user wants it divided or done by another agent or model; anything else you do faster and cheaper yourself. Read just enough to see the parts, and fix the names they share. Do one part yourself and hand over the others in one step, about equally large, each with files of its own; let each test only its own part and answer in a few lines. Then end your turn: all answers come in one message, with what the tests of the project say when Cosmo could run them. Put the parts together and correct small things yourself; do not read again what a part did well, and run the tests only after a change or when no result came.',
    params: {
      task: required(text('all it has to know, with the files that are its to change: it sees the project, and nothing of your conversation')),
      title: text('a few words for the user'),
      to: text('a member of your team, when you were told of one'),
      agent: text('claude, codex, …; default: the same agent as you'),
      model: text('a model of that agent; default: yours'),
      effort: text('how hard it thinks: low, medium, high, …'),
      worktree: flag('in a git worktree and branch of its own, which you merge: only when two must change the same files. Default: in your folder'),
      after: texts('ids or titles of tasks it builds on: it begins by itself after them, with their answers')
    },
    read_only: false,
    // It may do no more than the one that asks.
    in_plan: true,
    run: (args, session) => ask(session, 'start', args)
  }),
  tool({
    name: 'task_read',
    description: 'Where a task you handed over is, and its whole answer once there is one; without `id` all of them. Not for waiting: answers come by themselves.',
    params: { id: text('the id delegate_task gave') },
    read_only: true,
    run: (args, session) => ask(session, args.id === null ? 'list' : 'read', args)
  }),
  tool({
    name: 'task_send',
    description: 'Say something to the agent of a task: it takes it into what it does now, or goes on with it in the same conversation. Its answer comes like the first one. For more work on the same part this is cheaper than a new task: it knows the files.',
    params: { id, message: required(text('the message')) },
    read_only: false,
    in_plan: true,
    run: (args, session) => ask(session, 'send', args)
  }),
  tool({ name: 'task_stop', description: 'Stop a task you handed over.', params: { id }, read_only: false, in_plan: true, run: (args, session) => ask(session, 'stop', args) })
]
