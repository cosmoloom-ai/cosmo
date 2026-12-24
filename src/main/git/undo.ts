import { newId } from '../../core/model'
import { text } from '../text'

/** Steps the user can take back from the message that told of them. The last ones only: an older message is gone. */
const KEEP = 40

export class UndoList {
  private readonly steps = new Map<string, (id: string) => Promise<unknown>>()

  add(step: (id: string) => Promise<unknown>): string {
    const id = newId('undo')
    this.steps.set(id, step)
    if (this.steps.size > KEEP) this.steps.delete(this.steps.keys().next().value!)
    return id
  }

  /** Once: a second click does nothing. */
  async run(id: string): Promise<void> {
    const step = this.steps.get(id)
    if (!step) throw new Error(text('undo.gone'))
    this.steps.delete(id)
    await step(id)
  }
}
