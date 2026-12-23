import { newId } from '../../core/model'
import type { Ask } from '../../shared/browser'
import type { Question } from './guard'
import type { Tab } from './tab'

interface Open {
  ask: Ask
  tab: Tab | null
  answer(value: string | null): void
}

/** What pages wait for the user to answer, one after the other. A page that stopped for its question comes first. */
export class Asks {
  private readonly open: Open[] = []

  constructor(private readonly changed: () => void) {}

  get current(): Ask | null {
    return this.open[0]?.ask ?? null
  }

  /** The question a page stopped for; nothing in it goes on before that is answered. */
  dialogOf(tab: Tab | null): Extract<Ask, { kind: 'dialog' }> | null {
    const ask = this.open.find((one) => one.tab === tab && one.ask.kind === 'dialog')?.ask
    return ask?.kind === 'dialog' ? ask : null
  }

  /** What the user says: a text (which can be empty) is a yes, null a no. It is a no as well when the page is gone. */
  put(question: Question, tab: Tab | null): Promise<string | null> {
    return new Promise((resolve) => {
      const one: Open = { ask: { ...question, id: newId('ask') } as Ask, tab, answer: resolve }
      if (question.kind === 'dialog') this.open.unshift(one)
      else this.open.push(one)
      this.changed()
    })
  }

  answer(id: string, value: string | null): void {
    const at = this.open.findIndex(({ ask }) => ask.id === id)
    if (at < 0) return
    this.open.splice(at, 1)[0]!.answer(value)
    this.changed()
  }

  /** The page is another one now, or gone. */
  drop(tab: Tab | null): void {
    const gone = this.open.filter((one) => tab === null || one.tab === tab)
    for (const { ask } of gone) this.answer(ask.id, null)
  }
}
