import type { AcpServer } from '../mcp/launch'
import type { Permission } from '../providers'
import { Emit } from '../session/emit'
import { slashCommand } from '../session/composer_text'
import { text, type Json } from '../session/json'
import type { LeftCommand } from '../session/types'

/** What a session begins with. A null leaves something as the agent has it. */
export interface Opening {
  cwd: string
  /** The agent's own session to go on with. */
  resume: string | null
  model: string | null
  /** The agent's own name of a level. */
  effort: string | null
  access: Permission
  /** What the agent calls its modes, by what they allow, where its names do not tell. */
  modes: Partial<Record<Permission, string>>
  /** More folders the agent may read. */
  folders: string[]
  /** MCP servers, for a protocol that has a place for them. */
  servers: AcpServer[]
  /** Whether Cosmo's own server is one of them. */
  own_server: boolean
  /** What the agent is to know from the start, for one that has a place for it. */
  rules: string | null
  /** The user chose in Cosmo that it runs on an API key. */
  own_key: boolean
}

/** What can be changed while a session runs. */
export interface Change {
  model?: string | null
  effort?: string | null
  access?: Permission
}

/**
 * One agent's language. It turns what the agent says into what the chat shows (`out`), and what Cosmo wants into messages.
 *
 * It learns from the lines of both sides alone, its own included, and keeps what it has to remember in `state`, which is saved with the
 * chat: a Cosmo that comes back to a session goes on from there. So the same lines always have to lead to the same state and answers.
 */
export abstract class Adapter<State extends object = object> {
  readonly out = new Emit()

  constructor(
    readonly state: State,
    private readonly put: (text: string) => void
  ) {}

  /** The session is there and takes messages. */
  abstract readonly isOpen: boolean
  /** A turn runs. */
  abstract readonly inTurn: boolean

  /** What it has helpers of its own do. They work on when its turn is over, and it takes messages meanwhile. */
  get helpers(): readonly string[] {
    return []
  }

  /** One of them is done, and the turn that the agent begins by itself for that has not begun. */
  get goesOn(): boolean {
    return false
  }

  /** Commands it left running when its turn was over. A server is one, too. */
  get leftRunning(): readonly LeftCommand[] {
    return []
  }

  /** It is in a turn that it began by itself and does not say the end of: that is over once nothing comes for a while. */
  get endsQuietly(): boolean {
    return false
  }

  /** Nothing came for a while. */
  wentQuiet(): void {}

  /** The agent's own record of the session, where it says which file that is. */
  get record(): string | null {
    return null
  }

  /** Begin: `ready` tells when the session is there. */
  abstract open(opening: Opening): void
  /** The agent said `message`. */
  abstract heard(message: Json): void
  /** Cosmo said `message`: just now, or before it was started again. */
  protected abstract said(message: Json): void
  /** A message of the user's: it starts a turn, or goes into the one that runs. */
  abstract send(text: string): void
  /** End the turn. */
  abstract interrupt(): void
  /** Answer a permission request. */
  abstract answer(request: string, allow: boolean, why?: string): void
  /** Answer a question; null: the user has no answer. */
  reply(_request: string, _text: string | null): void {}
  /** Whether the agent still waits for the answer to `request`. */
  abstract waitsFor(request: string): boolean
  /** Whether `change` can be made now. */
  abstract can(change: Change): boolean
  abstract change(change: Change): void

  /** The agent told what it takes after a `/`. */
  protected offers(commands: readonly Json[], hintOf: (command: Json) => string): void {
    if (commands.length > 0) this.out.signal({ kind: 'commands', items: commands.map((one) => slashCommand(text(one.name), text(one.description), hintOf(one))) })
  }

  /** Pieces of what the agent says were not heard. */
  missed(): void {}

  /** Cosmo said `message` earlier, or the Cosmo before this one did. */
  recall(message: Json): void {
    this.said(message)
  }

  protected say(message: object): void {
    this.put(JSON.stringify(message))
    this.said(message as Json)
  }
}
