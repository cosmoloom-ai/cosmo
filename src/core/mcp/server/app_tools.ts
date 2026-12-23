import * as control from '../../control'
import { choice, flag, integer, object, rawText, required, text, texts, tool, ToolError } from './tool'

/** Tools about what the window shows: calls of the control API, so they need the app running. */

/**
 * Longest wait a tool accepts. Agents' MCP clients give up on a tool call on their own (Codex after a minute by default), so waits
 * default lower.
 */
const MAX_WAIT_MS = 600_000
const DEFAULT_WAIT_MS = 50_000

const workspace = text("workspace handle (ws1) or folder; default: this session's workspace")
const terminal = required(text("terminal handle (ws1.term2), an agent's terminal (ws1.agent1) or a terminal id"))
const agent = required(text('agent name, its terminal handle (ws1.agent1) or its session id'))
const timeout_ms = integer('give up after this many milliseconds (default 50000, at most 600000); call again to keep waiting')
const lines = integer('last N rows')

const waitOf = (ms: number | null): number => Math.min(ms ?? DEFAULT_WAIT_MS, MAX_WAIT_MS)

export const APP_TOOLS = [
  tool({
    name: 'app_status',
    description: 'What the Cosmo window shows now: version, the active workspace, terminal and agent, the agents and the inbox. Needs the Cosmo app running.',
    params: {},
    read_only: true,
    run: (_, session) => session.app('app.status'),
  }),
  tool({
    name: 'workspace_list',
    description: 'The workspaces open in Cosmo, with their handles (ws1, ws2…) and folders. Needs the Cosmo app running.',
    params: {},
    read_only: true,
    run: (_, session) => session.app('workspace.list'),
  }),
  tool({
    name: 'terminal_list',
    description: 'Shell terminals of a workspace (handles like ws1.term2, names, folders, whether running). Needs the Cosmo app running.',
    params: { workspace },
    read_only: true,
    run: (args, session) => session.app('pane.list', args),
  }),
  tool({
    name: 'terminal_read',
    description: "A terminal's text: what it shows, or its recent output. Works on an agent's terminal too (ws1.agent1). Needs the Cosmo app running.",
    params: { terminal, lines, source: choice(['recent', 'visible', 'recent-unwrapped'], 'recent output (default) or the visible screen') },
    read_only: true,
    run: (args, session) => session.app('pane.read', { ...args, source: args.source ?? 'recent', format: 'text' }),
  }),
  tool({
    name: 'terminal_send',
    description: 'Type text into a terminal (pasted as one block), then press keys. Use `enter: true` to run a command. Needs the Cosmo app running.',
    params: {
      terminal,
      text: rawText('text to type'),
      keys: texts('keys pressed after the text: enter, esc, tab, ctrl+c, up, down, shift+tab, f1…'),
      enter: flag('press Enter after the text'),
    },
    read_only: false,
    async run(args, session) {
      const keys = args.enter ? [...args.keys, 'enter'] : args.keys
      if (!args.text && !keys.length) throw new ToolError('give `text`, `keys` or `enter`')
      await session.app('pane.input', { terminal: args.terminal, text: args.text ?? '', keys })
      return { ok: true }
    },
  }),
  tool({
    name: 'terminal_create',
    description: 'Open a new terminal in a new tab of a workspace. Answers with its handle. It takes the focus only when asked. Needs the Cosmo app running.',
    params: { workspace, cwd: text('folder to start in; default: the workspace'), name: text('tab name'), focus: flag('show it') },
    read_only: false,
    run: (args, session) => session.app('tab.create', { ...args, cwd: args.cwd && session.absolute(args.cwd) }),
  }),
  tool({
    name: 'terminal_wait',
    description: 'Wait until a line of a terminal contains `text` (or matches `regex`); output already shown counts. Needs the Cosmo app running.',
    params: { terminal, text: text('a line containing this'), regex: text('or a line matching this'), timeout_ms },
    read_only: true,
    run(args, session) {
      if (!args.text && !args.regex) throw new ToolError('give `text` or `regex`')
      const wait = waitOf(args.timeout_ms)
      return session.app('pane.wait', { ...args, timeout_ms: wait }, wait)
    },
  }),
  tool({
    name: 'agent_list',
    description: 'Agent sessions in Cosmo (names, handles, kinds, states: idle, working, blocked, done). Needs the Cosmo app running.',
    params: { workspace },
    read_only: true,
    run: (args, session) => session.app('agent.list', args),
  }),
  tool({
    name: 'agent_read',
    description: "What an agent session's terminal shows (its recent output). Needs the Cosmo app running.",
    params: { agent, lines },
    read_only: true,
    async run(args, session) {
      // `lines` is the same text again, split for `cosmo agent read`.
      const { lines: _, ...shown } = (await session.app('agent.read', { ...args, source: 'recent', format: 'text' })) as Record<string, unknown>
      return shown
    },
  }),
  tool({
    name: 'agent_start',
    description:
      "Start another coding agent in Cosmo, optionally with a first prompt; answers once it takes input. `kind` is the agent's id (claude, codex, gemini, opencode, copilot, amp, …). Needs the Cosmo app running.",
    params: {
      name: required(text('a name to address it by: lowercase letters, digits, - and _, starting with a letter')),
      kind: required(text('agent id: claude, codex, gemini, opencode, …')),
      cwd: text('folder; default: the workspace'),
      prompt: text('first message'),
      timeout_ms: integer('how long it may take to start (default 30000)'),
    },
    read_only: false,
    run(args, session) {
      const wait = Math.min(Math.max(args.timeout_ms ?? 30_000, 3_001), 300_000)
      return session.app('agent.start', { ...args, cwd: args.cwd && session.absolute(args.cwd), timeout_ms: wait }, wait)
    },
  }),
  tool({
    name: 'agent_prompt',
    description:
      'Send a prompt to an agent session (refused while it waits for an answer). With `wait`, answers when it is idle, done or blocked again. Needs the Cosmo app running.',
    params: { agent, text: required(text('the prompt')), wait: flag('wait for the agent to finish its turn'), timeout_ms },
    read_only: false,
    run({ agent, text, wait, timeout_ms }, session) {
      if (!wait) return session.app('agent.prompt', { agent, text })
      const ms = waitOf(timeout_ms)
      return session.app('agent.prompt', { agent, text, wait: { timeout_ms: ms } }, ms)
    },
  }),
  tool({
    name: 'agent_wait',
    description: 'Wait until an agent session reaches a state (default: idle, done or blocked). Needs the Cosmo app running.',
    params: { agent, until: texts('states: idle, working, blocked, done, unknown'), timeout_ms },
    read_only: true,
    run(args, session) {
      const wait = waitOf(args.timeout_ms)
      return session.app('agent.wait', { ...args, timeout_ms: wait }, wait)
    },
  }),
  tool({
    name: 'file_open',
    description: "Open a file in Cosmo's code view, optionally at a line, so the user sees it. Needs the Cosmo app running.",
    params: { path: required(text('file; relative paths are from the workspace')), line: integer('line number'), focus: flag('bring the window forward') },
    read_only: false,
    async run(args, session) {
      const path = session.absolute(args.path)
      await session.app('file.open', { ...args, path })
      return { ok: true, path }
    },
  }),
  tool({
    name: 'notification_show',
    description: 'Show the user a notice in Cosmo. Needs the Cosmo app running.',
    params: { title: required(text('title')), body: text('text'), sound: choice(['none', 'done', 'request'], 'sound to play') },
    read_only: false,
    in_plan: true,
    async run(args, session) {
      await session.app('notification.show', args)
      return { ok: true }
    },
  }),
  tool({
    name: 'app_call',
    description:
      "Call any method of Cosmo's control API (`api_methods` lists them with their parameters), e.g. layout.get, pane.split, workspace.focus. Needs the Cosmo app running.",
    params: { method: required(text('method name, e.g. pane.split')), params: object('its parameters') },
    read_only: false,
    run({ method, params }, session) {
      if (method === 'events.subscribe') throw new ToolError('events.subscribe streams events over the socket; use `cosmo events subscribe` in a terminal')
      if (!control.known(method)) throw new ToolError(`unknown method \`${method}\`; api_methods lists them`)
      // Waiting methods carry their own timeout.
      const wait = params?.timeout_ms
      return session.app(method, params ?? {}, typeof wait === 'number' ? Math.min(wait, MAX_WAIT_MS) : undefined)
    },
  }),
  tool({
    name: 'api_methods',
    description: "Every method of Cosmo's control API (for app_call): name, what it does, parameters and result. Works without the app.",
    params: {},
    read_only: true,
    run: () => control.schemaJson().methods,
  }),
]
