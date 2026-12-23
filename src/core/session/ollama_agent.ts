import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import * as bus from '../bus'
import { Store, writeAtomic } from '../store'
import { sleep } from '../util/async'
import { reason } from '../util/paths'
import { chat, openModel } from './ollama_client'
import type { Message, Window } from './ollama_client'
import { Conversation } from './ollama_conversation'
import { Tools, accessOf, toolsFor } from './ollama_tools'
import type { Access } from './ollama_tools'
import { newUuid } from './uuid'

// Cosmo's own agent for local models, run by `cosmo ollama` in a terminal of its own. It writes all that happens to the
// run's journal (`.cosmo/runs/<run>.ollama.jsonl`), which the window follows (`ollama_journal.ts`), and the conversation
// itself to `<run>.ollama.json`, from which it resumes.

const INSTRUCTIONS = 'You are a coding assistant in the current project. Use the provided tools for project tasks. Report actual results.'
/** Requests in one turn, and tool calls in one answer. */
const MAX_STEPS = 16
/** The journal gets a growing answer this often. */
const SHOW_MS = 150
const DECISION_LOOK_MS = 200

/** `cosmo ollama --model <tag> [--port n] [--resume <run>] [--read-only | --auto-edit | --allow-all] [-- <prompt>]` */
export async function run(args: readonly string[]): Promise<void> {
  const id = process.env.COSMO_RUN_ID ?? ''
  if (!/^[\w-]+$/.test(id)) throw new Error('Invalid session id')
  if (!process.env.COSMO_WORKSPACE) throw new Error('Missing Cosmo workspace')
  const store = new Store(process.env.COSMO_WORKSPACE)

  const split = args.indexOf('--')
  const options = split < 0 ? args : args.slice(0, split)
  const option = (name: string): string | undefined => (options.includes(name) ? options[options.indexOf(name) + 1] : undefined)
  const model = option('--model')
  if (!model) throw new Error('Choose a local model')
  const port = Number(option('--port') ?? 11434)

  const history = path.join(store.runsDir(), `${id}.ollama.json`)
  const resumed = option('--resume') === id && fs.existsSync(history)
  const messages: Message[] = resumed ? JSON.parse(fs.readFileSync(history, 'utf8')) : [{ role: 'system', content: INSTRUCTIONS }]
  const root = fs.realpathSync.native(process.cwd())
  const session = new OllamaSession({ store, id, root, port, model, access: accessOf(options) }, messages, await openModel(port, model))

  // What is typed while the model works waits here.
  const typed = createInterface({ input: process.stdin, terminal: false })
  const lines = typed[Symbol.asyncIterator]()
  session.record({ event: 'ready', id })
  console.log(`Ollama · ${model}`)
  let prompt = split < 0 ? undefined : args[split + 1]
  while (true) {
    if (prompt === undefined) {
      process.stdout.write('› ')
      const next = await lines.next()
      if (next.done) break
      prompt = next.value
    }
    const line = prompt.trim()
    prompt = undefined
    if (line === '/exit') break
    if (!line) continue
    if (await session.turn(line)) writeAtomic(history, JSON.stringify(session.messages()))
  }
  typed.close()
}

interface Setup {
  store: Store
  id: string
  /** The project, as a real path. */
  root: string
  port: number
  model: string
  access: Access
}

export class OllamaSession {
  private readonly journal: string
  private readonly conversation: Conversation
  private readonly tools: Tools

  constructor(private readonly setup: Setup, messages: Message[], private readonly window: Window) {
    this.journal = path.join(setup.store.runsDir(), `${setup.id}.ollama.jsonl`)
    this.conversation = new Conversation(messages, window)
    this.tools = new Tools(setup.root, setup.access, (call, tool, detail) => this.approve(call, tool, detail))
  }

  messages(): readonly Message[] {
    return this.conversation.messages
  }

  record(event: object): void {
    fs.appendFileSync(this.journal, `${JSON.stringify(event)}\n`)
  }

  /** Answer a prompt. False when it failed: the conversation is then as it was before. */
  async turn(prompt: string): Promise<boolean> {
    const before = [...this.conversation.messages]
    try {
      this.record({ event: 'user', text: prompt })
      this.conversation.ask(this.expand(prompt))
      await this.work()
      this.record({ event: 'done' })
      return true
    } catch (e) {
      this.conversation.messages = before
      console.error(reason(e))
      this.record({ event: 'error', text: reason(e) })
      return false
    }
  }

  /** Ask the model and run the tools it calls until it only answers. */
  private async work(): Promise<void> {
    const tools = toolsFor(this.setup.access)
    for (let step = 0; step < MAX_STEPS; step++) {
      const dropped = this.conversation.fit(tools)
      if (dropped > 0) this.record({ event: 'trimmed', count: dropped })
      const message = await this.answer(tools)
      this.conversation.messages.push(message)
      if (!message.tool_calls) {
        if (!message.content.trim()) throw new Error('Empty Ollama response')
        return
      }
      for (const call of message.tool_calls) await this.call(call.function.name, call.function.arguments)
    }
    throw new Error('Tool limit reached for this turn')
  }

  private async answer(tools: object[]): Promise<Message> {
    const { port, model } = this.setup
    const id = newUuid()
    const news = { delta: '', thinking_delta: '' }
    let shown = performance.now()
    const { message, thinking, prompt_tokens } = await chat(port, model, this.conversation.messages, tools, this.window, (said, thought) => {
      process.stdout.write(said.replaceAll('\x1b', ''))
      news.delta += said
      news.thinking_delta += thought
      if (performance.now() - shown < SHOW_MS) return
      shown = performance.now()
      for (const event of ['thinking_delta', 'delta'] as const) {
        if (news[event]) this.record({ event, id, text: news[event] })
        news[event] = ''
      }
    })
    this.conversation.counted(prompt_tokens)
    const text = message.content.trim()
    if (text) console.log()
    if (thinking.trim()) this.record({ event: 'thinking', id, text: thinking })
    if (text) this.record({ event: 'reply', id, text })
    return message.tool_calls ? { ...message, tool_calls: message.tool_calls.slice(0, MAX_STEPS) } : message
  }

  private async call(name: string, args: ToolArguments): Promise<void> {
    const id = newUuid()
    this.record({ event: 'call', id, name, args })
    let ok = true
    const output = await this.tools.run(id, name, args).catch((e: unknown) => {
      ok = false
      return reason(e)
    })
    const text = this.conversation.capped(output)
    this.record({ event: 'result', id, name, text, ok })
    this.conversation.messages.push({ role: 'tool', tool_name: name, content: text })
  }

  /** Wait for the user's answer in Cosmo, as long as it takes. */
  private async approve(id: string, name: string, detail: string): Promise<void> {
    this.record({ event: 'approval', id, name, detail })
    console.log('Waiting for approval in Cosmo')
    let allow: boolean | null
    while ((allow = bus.takeDecision(this.setup.store, this.setup.id, id)) === null) await sleep(DECISION_LOOK_MS)
    this.record({ event: 'approval_taken', id })
    if (!allow) throw new Error('User declined')
  }

  /** Cosmo types a long message as a line that points to a file of this run: the model gets what is in the file. */
  private expand(prompt: string): string {
    const file = /^Read the (?:Cosmo task brief|message from the user) at (.+) and follow it\.$/.exec(prompt)?.[1]
    if (!file || path.dirname(file) !== this.setup.store.runsDir()) return prompt
    const name = path.basename(file)
    const own = name === `${this.setup.id}.prompt.md` || (name.startsWith(`${this.setup.id}.message-`) && name.endsWith('.md'))
    return own && fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, 'utf8') : prompt
  }
}

type ToolArguments = Parameters<Tools['run']>[2]
