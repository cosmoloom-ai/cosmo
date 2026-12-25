/**
 * The script of a stand-in for the agents Cosmo is connected to. Its arguments say which language it speaks: Claude Code's, Codex's or the ACP. What it
 * does is the same in all three, and its first word of a message says what. Started without them it is in its terminal.
 *
 * `mood`: `trust`: its terminal asks, after a moment, whether the folder is trusted; `signed_out`; `silent`: it never answers; `broken`: it ends at once; `stubborn`: it does not end a turn when it is told to;
 * `deaf`: it works on when nobody listens to it any more, as the real ones do in the middle of a turn.
 * `hands`: a function that does what each message says instead, and returns its answer.
 */
export const connectedScript = (mood = '', hands = 'null'): string => `const mood = ${JSON.stringify(mood)}\nconst hands = ${hands}\n${SCRIPT}`

const SCRIPT = String.raw`
const crypto = require('crypto'), readline = require('readline')
// What Cosmo asks an agent without starting it.
const asked = { '--version': '1.0.0', auth: '{"loggedIn":true}', login: 'Logged in using ChatGPT' }[args[0]]
if (asked) {
  process.stdout.write(asked + '\n')
  process.exit(0)
}
const say = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const note = (message) => process.env.COSMO_WORKSPACE && fs.appendFileSync(path.join(process.env.COSMO_WORKSPACE, 'heard.jsonl'), JSON.stringify(message) + '\n')
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (file) => { while (!fs.existsSync(path.join(process.env.COSMO_WORKSPACE, file))) await wait(10) }

const COMMANDS = [{ name: 'compact', description: 'Make room' }, { name: 'tidy', description: 'Tidy up' }]

const language = args.includes('-p') ? claude : args.includes('app-server') ? codex : args.includes('acp') ? acp : null
note({ started: args, pid: process.pid, language: language?.name ?? 'terminal', cache: process.env.CLAUDE_CODE_PROMPT_CACHE_TTL ?? null })
if (!language) {
  process.stdout.write('IN TERMINAL ' + args.join(' ') + '\n❯ ')
  if (mood === 'trust') setTimeout(() => process.stdout.write('\x1b[2J\x1b[HTrust this folder?\n› 1. Trust and continue\n  2. Back\n'), 1500)
  setInterval(() => {}, 1000)
} else if (mood === 'broken') {
  process.stderr.write('config.toml is broken\n')
  process.exit(2)
} else {
  const hear = language()
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line)
    note(message)
    if (mood !== 'silent') hear(message)
  }).on('close', () => mood === 'deaf' || process.exit(0))
  if (mood === 'deaf') process.stdout.on('error', () => {})
}

/** The turn under way: what steers it, and what stops it. */
let turn = null
async function work(words, me) {
  const [first, ...rest] = words.split(' ')
  const more = rest.join(' ')
  turn = { me, steer: () => {}, over: false }
  const mine = turn
  const end = (how) => {
    if (mine.over) return
    mine.over = true
    turn = null
    me.end(how)
  }
  mine.end = end
  if (hands) {
    me.reply(hands(words))
    return end('done')
  }
  switch (first) {
    case 'run': {
      const allowed = await me.ask(more)
      if (mine.over) return
      me.tool(more, allowed)
      me.reply(allowed ? 'ran it' : 'did not run it')
      return end('done')
    }
    case 'question':
      me.reply('you said ' + (await me.question('Which one?', ['Red', 'Blue'])))
      return end('done')
    case 'plan':
      me.reply(await me.plan())
      return end('done')
    case 'wait':
      mine.steer = (text) => {
        me.reply('also ' + text)
        end('done')
      }
      return
    case 'talk':
      for (let i = 0; !mine.over; i++) {
        me.tool('step ' + i, true)
        me.reply('Step ' + i + ' is done, and a few more words about it.')
        await wait(500)
      }
      return
    case 'until':
      await until(more)
      me.reply('it is there')
      return end('done')
    case 'share':
      // Claude Code only: a helper of its own goes on when the turn is over, until that file is there.
      void me.share(more)
      me.reply('shared it')
      return end('done')
    case 'die':
      process.stderr.write('out of memory\n')
      process.exit(3)
    case 'limit':
    case 'fail':
      return end(first)
    default:
      me.reply('heard ' + words.slice(0, 40))
      return end('done')
  }
}
const stop = () => mood !== 'stubborn' && turn?.end('interrupted')

function claude() {
  const session = valueOf('--resume') ?? valueOf('--session-id')
  const file = path.join(process.env.COSMO_HOME_DIR, '.claude', 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'), session + '.jsonl')
  const waiting = new Map()
  const record = (message) => {
    const whole = { uuid: crypto.randomUUID(), session_id: session, parent_tool_use_id: null, ...message }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify({ parentUuid: null, isSidechain: false, sessionId: session, ...whole }) + '\n')
    say(whole)
  }
  const request = (name, input) => new Promise((resolve) => {
    const request_id = crypto.randomUUID()
    waiting.set(request_id, resolve)
    say({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name: name, input } })
  })
  let model = valueOf('--model') ?? 'standard'
  const begin = () => say({ type: 'system', subtype: 'init', session_id: session, model, apiKeySource: 'none' })
  /** What works in the background: a helper of its own, and a server that never ends. */
  let helper = null
  const tellTasks = () => say({ type: 'system', subtype: 'background_tasks_changed', tasks: [
    ...(helper ? [helper] : []), { task_id: 'b1', task_type: 'local_bash', description: 'Serve the page' }
  ] })
  const me = {
    share: async (file) => {
      const mine = helper = { task_id: 'a1', task_type: 'local_agent', description: 'Look around' }
      tellTasks()
      await until(file)
      if (helper !== mine) return
      helper = null
      tellTasks()
      // It dies without a word: Claude is not told, and begins no turn.
      if (file === 'dies') return
      begin()
      void work('from its helper', me)
    },
    ask: async (command) => (await request('Bash', { command })).behavior === 'allow',
    plan: async () => { const { behavior, message } = await request('ExitPlanMode', { plan: 'All is well.' }); return behavior + ': ' + message },
    question: async (question, options) => {
      const got = await request('AskUserQuestion', { questions: [{ question, options: options.map((label) => ({ label })) }] })
      return got.updatedInput?.answers?.[question] ?? 'nothing'
    },
    tool: (command, ok) => {
      const id = crypto.randomUUID()
      record({ type: 'assistant', message: { id: 'm' + id, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })
      record({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'output', is_error: !ok }] } })
    },
    reply: (text) => {
      const id = 'm' + crypto.randomUUID()
      say({ type: 'stream_event', event: { type: 'message_start', message: { id } } })
      say({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
      for (const part of text.match(/.{1,5}/g)) say({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } } })
      record({ type: 'assistant', message: { id, model, role: 'assistant', content: [{ type: 'text', text }] } })
    },
    end: (how) => {
      for (const [request_id] of waiting) say({ type: 'control_cancel_request', request_id })
      waiting.clear()
      const base = { type: 'result', session_id: session, modelUsage: {} }
      if (how === 'done') return say({ ...base, subtype: 'success', is_error: false, result: '', terminal_reason: 'completed' })
      if (how === 'interrupted') return say({ ...base, subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' })
      if (how === 'limit') say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } })
      say({ ...base, subtype: 'success', is_error: true, result: how === 'limit' ? 'Limit reached' : 'The model is overloaded' })
    }
  }
  return (message) => {
    if (message.type === 'control_response') {
      const { request_id, response } = message.response
      waiting.get(request_id)?.(response)
      waiting.delete(request_id)
    } else if (message.type === 'control_request') {
      const { subtype } = message.request
      const account = mood === 'signed_out' ? { tokenSource: 'none', apiProvider: 'firstParty' } : { apiProvider: 'firstParty', subscriptionType: 'max' }
      if (subtype === 'set_model') model = message.request.model
      if (subtype === 'interrupt' && helper) {
        helper = null
        tellTasks()
      }
      say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: subtype === 'initialize' ? { account, commands: COMMANDS.map((one) => ({ ...one, argumentHint: '' })) } : {} } })
      if (subtype === 'interrupt') stop()
    } else if (message.type === 'user') {
      const words = message.message.content
      const taken = () => record({ ...message, session_id: session, isReplay: true })
      if (turn) {
        taken()
        return turn.steer(words)
      }
      begin()
      taken()
      void work(words, me)
    }
  }
}

/** Codex's app server and the ACP number their requests alike. */
function rpc(envelope) {
  const waiting = new Map()
  let count = 100
  return {
    waiting,
    notice: (method, params) => say({ ...envelope, method, params }),
    answer: (id, result) => say({ ...envelope, id, result }),
    refuse: (id, code, message) => say({ ...envelope, id, error: { code, message } }),
    ask: (method, params) => new Promise((resolve) => {
      waiting.set(++count, resolve)
      say({ ...envelope, id: count, method, params })
    }),
    take: ({ id, result }) => {
      waiting.get(id)?.(result)
      waiting.delete(id)
    }
  }
}

function codex() {
  const { notice, answer, refuse, ask, take, waiting } = rpc({})
  let threadId = crypto.randomUUID()
  let items = 0
  let turnId = null
  const item = (method, one) => notice(method, { threadId, turnId, item: one })
  const user = (text) => item('item/completed', { type: 'userMessage', id: 'u' + ++items + turnId, content: [{ type: 'text', text }] })
  const me = {
    ask: async (command) => (await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'c', command })).decision === 'accept',
    question: async (question, options) => {
      const got = await ask('item/tool/requestUserInput', { threadId, turnId, questions: [{ id: 'q', question, options: options.map((label) => ({ label })) }] })
      return got.answers.q.answers[0] ?? 'nothing'
    },
    tool: (command, ok) => item('item/completed', {
      type: 'commandExecution', id: 'c' + ++items + turnId, command: "/bin/zsh -lc '" + command + "'", status: ok ? 'completed' : 'declined', aggregatedOutput: 'output', exitCode: ok ? 0 : null
    }),
    reply: (text) => {
      const id = 'a' + ++items + turnId
      item('item/started', { type: 'agentMessage', id, text: '' })
      for (const delta of text.match(/.{1,5}/g)) notice('item/agentMessage/delta', { threadId, turnId, itemId: id, delta })
      item('item/completed', { type: 'agentMessage', id, text })
    },
    end: (how) => {
      waiting.clear()
      if (how === 'limit') notice('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } })
      const error = how === 'limit' ? { message: 'Limit reached', codexErrorInfo: 'usageLimitExceeded' } : how === 'fail' ? { message: 'The model is overloaded' } : null
      notice('turn/completed', { threadId, turn: { id: turnId, status: error ? 'failed' : how === 'interrupted' ? 'interrupted' : 'completed', error } })
      turnId = null
    }
  }
  return (message) => {
    const { id, method, params } = message
    if (!method) return take(message)
    switch (method) {
      case 'initialize':
        return answer(id, {})
      case 'account/read':
        return answer(id, { account: mood === 'signed_out' ? null : { type: 'chatgpt' }, requiresOpenaiAuth: true })
      case 'config/read':
        return answer(id, { config: {} })
      case 'thread/start':
        return answer(id, { thread: { id: threadId, path: null }, model: params.model ?? 'standard' })
      case 'thread/resume':
        threadId = params.threadId
        return answer(id, { thread: { id: threadId, path: null }, model: 'standard' })
      case 'turn/start':
        turnId = crypto.randomUUID()
        answer(id, { turn: { id: turnId } })
        notice('turn/started', { threadId, turn: { id: turnId } })
        user(params.input[0].text)
        return void work(params.input[0].text, me)
      case 'turn/steer':
        if (!turn) return refuse(id, -32600, 'no active turn')
        answer(id, {})
        user(params.input[0].text)
        return turn.steer(params.input[0].text)
      case 'turn/interrupt':
        answer(id, {})
        return stop()
      case 'model/list':
        return answer(id, { data: [] })
    }
  }
}

function acp() {
  const { notice, answer, refuse, ask, take, waiting } = rpc({ jsonrpc: '2.0' })
  let sessionId = crypto.randomUUID()
  let prompt = null
  let calls = 0
  const update = (one) => notice('session/update', { sessionId, update: one })
  const configOptions = [
    { type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'big', options: [{ value: 'big', name: 'Big' }, { value: 'small', name: 'Small' }] },
    { type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] }
  ]
  const me = {
    ask: async (command) => {
      const toolCall = { toolCallId: 't' + ++calls, title: command, kind: 'execute', rawInput: { command } }
      const { outcome } = await ask('session/request_permission', {
        sessionId, toolCall, options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' }]
      })
      return outcome.optionId === 'yes'
    },
    question: async (question, options) => {
      const toolCall = { toolCallId: 't' + ++calls, title: question, kind: 'other' }
      const { outcome } = await ask('session/request_permission', { sessionId, toolCall, options: options.map((name) => ({ optionId: name, name, kind: 'allow_once' })) })
      return outcome.optionId ?? 'nothing'
    },
    tool: (command, ok) => update({
      sessionUpdate: 'tool_call_update', toolCallId: 't' + calls, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: 'output' } }]
    }),
    reply: (text) => {
      for (const part of text.match(/.{1,5}/g)) update({ sessionUpdate: 'agent_message_chunk', messageId: 'm' + calls, content: { type: 'text', text: part } })
    },
    end: (how) => {
      waiting.clear()
      if (how === 'done' || how === 'interrupted') answer(prompt, { stopReason: how === 'done' ? 'end_turn' : 'cancelled', usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 30, totalTokens: 150 } })
      else refuse(prompt, -32603, how === 'limit' ? 'You have hit your usage limit' : 'The model is overloaded')
    }
  }
  return (message) => {
    const { id, method, params } = message
    if (!method) return take(message)
    switch (method) {
      case 'initialize':
        return answer(id, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
      case 'session/new':
        if (mood === 'signed_out') return refuse(id, -32000, 'Authentication required')
        answer(id, { sessionId, configOptions })
        return update({ sessionUpdate: 'available_commands_update', availableCommands: COMMANDS })
      case 'session/load':
        sessionId = params.sessionId
        return answer(id, { configOptions })
      case 'session/set_config_option':
        configOptions.find((one) => one.id === params.configId).currentValue = params.value
        return answer(id, { configOptions })
      case 'session/prompt':
        prompt = id
        return void work(params.prompt[0].text, me)
      case 'session/cancel':
        return stop()
    }
  }
}
`
