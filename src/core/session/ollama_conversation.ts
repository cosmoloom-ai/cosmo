import { Window } from './ollama_client'
import type { Message } from './ollama_client'

/** What a shortened tool output ends with. */
const CUT = "\n[output cut to fit the model's context]"

/** The least that is left of a shortened tool output. */
const MIN_OUTPUT = 200

/**
 * A conversation that fits the model's context: before each request the oldest exchanges go first, then long tool outputs
 * of the running turn are cut. Left to itself, Ollama would silently drop the start: the instructions and the tools.
 */
export class Conversation {
  /** Where the running turn starts. */
  private turn: number
  /** Bytes per token, for estimates: low at first (more tokens than likely), lower when Ollama counts more than estimated. */
  private perToken = 3
  private sent = 0

  constructor(
    public messages: Message[],
    private readonly window: Window
  ) {
    this.turn = messages.length
  }

  /** Start a turn. */
  ask(prompt: string): void {
    this.turn = this.messages.length
    this.messages.push({ role: 'user', content: prompt })
  }

  /** Make room before a request with `tools`; how many messages were left out. */
  fit(tools: readonly object[]): number {
    const budget = Window.budget(this.window)
    const sizes = this.messages.map(sizeOf)
    let size = [...sizes, ...tools.map(sizeOf)].reduce((a, b) => a + b, 0)
    const tokens = (): number => Math.ceil(size / this.perToken)

    // An exchange goes whole: a question with its answers and tool results. The instructions stay.
    const first = this.messages[0]?.role === 'system' ? 1 : 0
    let end = first
    while (tokens() > budget && end < this.turn) {
      do size -= sizes[end++]!
      while (end < this.turn && this.messages[end]!.role !== 'user')
    }
    const dropped = end - first
    this.messages.splice(first, dropped)
    this.turn -= dropped

    for (let i = this.turn; i < this.messages.length && tokens() > budget; i++) {
      const message = this.messages[i]!
      if (message.role !== 'tool') continue
      const over = Math.ceil((tokens() - budget) * this.perToken) + CUT.length
      const keep = Math.max(MIN_OUTPUT, message.content.length - over)
      if (keep >= message.content.length) continue
      const cut = { ...message, content: message.content.slice(0, keep) + CUT }
      size += sizeOf(cut) - sizeOf(message)
      this.messages[i] = cut
    }
    if (tokens() > budget) {
      throw new Error(
        `This turn needs about ${tokens()} tokens but the model's context leaves ${budget}. Use a model with a larger context (num_ctx in a Modelfile).`
      )
    }
    this.sent = size
    return dropped
  }

  /** Learn from how many tokens Ollama counted in the last request (0: not said). */
  counted(tokens: number): void {
    if (tokens > 0) this.perToken = Math.max(1.5, Math.min(this.perToken, this.sent / tokens))
  }

  /** A tool's output, at most a third of what the model sees. */
  capped(output: string): string {
    const cap = Math.max(2000, Math.min(16_000, Math.floor((Window.budget(this.window) * this.perToken) / 3)))
    return output.length > cap ? output.slice(0, cap) + CUT : output
  }
}

const sizeOf = (message: object): number => Buffer.byteLength(JSON.stringify(message))
