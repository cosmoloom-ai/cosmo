import type { Message } from '../shared/app'

/** Short messages for the user. What comes before a window is there waits for it. */
export class Messages {
  private waiting: Message[] = []
  private show: ((message: Message) => void) | null = null

  tell(message: Message): void {
    if (this.show) this.show(message)
    else this.waiting.push(message)
  }

  /** From now on `show` gets every message, those that waited first. Returns how to stop. */
  follow(show: (message: Message) => void): () => void {
    this.show = show
    for (const message of this.waiting.splice(0)) show(message)
    return () => {
      if (this.show === show) this.show = null
    }
  }
}
