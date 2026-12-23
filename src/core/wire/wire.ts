import { Emitter } from '../util/emitter'

/**
 * Whose a line is: the agent's (`<`), Cosmo's (`>`), or a piece of something that the agent also says whole later (`~`). Pieces are only
 * for who listens at the moment.
 */
export type Side = '<' | '>' | '~'

export interface WireLine {
  side: Side
  text: string
}

export interface WireEvents {
  /** A line of the agent, or one of Cosmo's that not this process wrote but the Cosmo before it. */
  line: WireLine
  /** The connection was lost for a while. What counts comes after all; the pieces do not. */
  gap: void
  /** Its program ended (true: well), after its last line; or it went with the background core (`lost`). */
  exit: boolean
}

/**
 * A program that Cosmo talks with over its input and output, a message a line, instead of through a terminal. The lines of both sides are
 * counted, pieces left out: who comes back to a wire goes on after the last one it has read.
 */
export abstract class Wire extends Emitter<WireEvents> {
  abstract readonly pid: number | null
  /** How its program ended; null while it runs. */
  exited: boolean | null = null
  /** It went with the background core. */
  lost = false
  /** The number of the last line. */
  number = 0
  /** The end of what the program said beside the conversation (stderr). */
  said = ''
  /** It runs in the background core and goes on when the app ends. */
  abstract readonly kept: boolean

  /** What was sent and is not counted yet: it may not have arrived. */
  get unsure(): readonly string[] {
    return []
  }

  abstract send(text: string): void
  /** Lines up to `number` are not needed any more: what they said is saved. */
  abstract saved(number: number): void
  /** Stop the program and everything it started; `exit` says when it ended. */
  abstract kill(): Promise<void>
  /** Nobody wants to know more of it: a program that still runs goes. */
  abstract forget(): void
  /** This app lets go of it. */
  abstract detach(): void

  protected ended(success: boolean): void {
    if (this.exited !== null) return
    this.exited = success
    this.emit('exit', success)
  }
}
