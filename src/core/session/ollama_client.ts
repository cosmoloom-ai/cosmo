import { items, number, parse, text } from './json'
import type { Json } from './json'

/** A tool the model wants to run. */
export interface ToolCall {
  function: { name: string; arguments: Json }
}

/** One message of a conversation, as Ollama takes it. */
export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: ToolCall[]
  tool_name?: string
}

/** Models that run on Ollama's servers are not local. */
export const localTag = (name: string): boolean => name !== '' && !/[:-]cloud$/.test(name)

/** The local models of the Ollama server on `port`. */
export async function tags(port: number): Promise<string[]> {
  const { models } = await json(port, 'tags')
  if (!Array.isArray(models)) throw new Error('Missing Ollama model list')
  return items(models).filter((m) => !text(m.remote_host)).map((m) => text(m.name)).filter(localTag)
}

async function checkInstalled(port: number, model: string): Promise<void> {
  if (localTag(model) && (await tags(port)).includes(model)) return
  throw new Error('Choose a downloaded local Ollama model. Refresh the list in Settings.')
}

/** One answer to one prompt, without tools. */
export async function complete(port: number, model: string, prompt: string): Promise<string> {
  const window = await openModel(port, model)
  const { message } = await chat(port, model, [{ role: 'user', content: prompt }], [], window, () => {})
  if (!message.content.trim()) throw new Error('Empty Ollama reply')
  return message.content
}

/** Used when a model sets no context of its own: Ollama's default is too small to work on code. */
const DEFAULT_CONTEXT = 8192

/** How much of a conversation a model sees. */
export interface Window {
  tokens: number
  /** The context to ask for; null: the model's own setting stands. */
  num_ctx: number | null
}

export const Window = {
  /** From what `/api/show` says: the context the server runs the model with, else the one its Modelfile sets, else our own. */
  of(show: Json): Window {
    const own = number(show.serving_context_length) || Number(/^\s*num_ctx\s+(\d+)/m.exec(text(show.parameters))?.[1] ?? 0)
    if (own > 0) return { tokens: own, num_ctx: null }
    const trained = Object.entries(show.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1]
    const tokens = Math.max(1024, Math.min(DEFAULT_CONTEXT, number(trained) || DEFAULT_CONTEXT))
    return { tokens, num_ctx: tokens }
  },

  /** Tokens for the conversation: the rest is kept for the answer. */
  budget: ({ tokens }: Window): number => tokens - Math.min(Math.max(512, Math.min(4096, Math.floor(tokens / 4))), Math.floor(tokens / 2))
}

/** Check that a model is there, and find how much it sees. */
export async function openModel(port: number, model: string): Promise<Window> {
  await checkInstalled(port, model)
  return Window.of(await json(port, 'show', { model }).catch(() => ({})))
}

export interface Answer {
  message: Message
  thinking: string
  /** Tokens Ollama counted in what it was sent (0: not said). */
  prompt_tokens: number
}

/** Ask the model; `on` gets each piece of text and of thinking as it comes. */
export async function chat(
  port: number, model: string, messages: readonly Message[], tools: readonly object[], window: Window, on: (text: string, thinking: string) => void
): Promise<Answer> {
  if (!localTag(model)) throw new Error('Choose a downloaded local Ollama model')
  const options = window.num_ctx === null ? {} : { options: { num_ctx: window.num_ctx } }
  // No limit on the whole answer: `fetch` itself gives up when nothing comes for five minutes (the model may have to load).
  const response = await request(port, 'chat', { model, messages, stream: true, tools, ...options })
  const message: Message = { role: 'assistant', content: '' }
  const calls: ToolCall[] = []
  let thinking = ''
  for await (const line of linesOf(response)) {
    if (!line.trim()) continue
    const piece = parse(line)
    if (!piece) throw new Error('Invalid Ollama response')
    if (text(piece.error)) throw new Error(text(piece.error))
    const [said, thought] = [text(piece.message?.content), text(piece.message?.thinking)]
    message.content += said
    thinking += thought
    calls.push(...(items(piece.message?.tool_calls) as unknown as ToolCall[]))
    if (said || thought) on(said, thought)
    if (!piece.done) continue
    if (calls.length > 0) message.tool_calls = calls
    return { message, thinking, prompt_tokens: number(piece.prompt_eval_count) }
  }
  throw new Error('Ollama stopped before the answer was complete')
}

async function json(port: number, call: string, body?: object): Promise<Json> {
  return (await (await request(port, call, body, AbortSignal.timeout(10_000))).json()) as Json
}

async function request(port: number, call: string, body?: object, signal?: AbortSignal): Promise<Response> {
  const post = body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  let response: Response
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/${call}`, { redirect: 'error', signal, ...post })
  } catch (e) {
    throw new Error(`Ollama does not answer on port ${port}`, { cause: e })
  }
  if (response.ok) return response
  const said = parse(await response.text().catch(() => ''))
  throw new Error(text(said?.error) || `Ollama answered ${response.status}`)
}

async function* linesOf(response: Response): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n')
    rest = lines.pop()!
    yield* lines
  }
  yield rest
}
