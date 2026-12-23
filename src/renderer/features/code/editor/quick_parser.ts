import { language, type LanguageSupport } from '@codemirror/language'
import type { Extension } from '@codemirror/state'

type Parser = LanguageSupport['language']['parser']
type Parse = ReturnType<Parser['createParse']>

/** So long may colouring take from a key press. By itself the editor gives it 20 ms: more than a frame, at every key, until all is read. */
const TURN_MS = 4
let until = Infinity

/** Does what a key press leads to; a parser of `quickly` ends its turn in it early. What is left is done when the window has time. */
export function inAKeyPress(work: () => void): void {
  until = performance.now() + TURN_MS
  try {
    work()
  } finally {
    until = Infinity
  }
}

/** One reading of a text. When its turn is over it hands out what it has as if that were all; the editor sees that the end is missing. */
class Turns implements Parse {
  stoppedAt: number | null = null

  constructor(private readonly inner: Parse) {}

  get parsedPos(): number {
    return this.inner.parsedPos
  }

  stopAt(at: number): void {
    this.stoppedAt = at
    this.inner.stopAt(at)
  }

  advance(): ReturnType<Parse['advance']> {
    if (performance.now() < until) return this.inner.advance()
    const { parsedPos, stoppedAt } = this.inner
    if (stoppedAt === null || stoppedAt > parsedPos) this.inner.stopAt(parsedPos)
    for (;;) {
      const tree = this.inner.advance()
      if (tree) return tree
    }
  }
}

/** A language that does not hold up typing, however long the text is. */
export function quickly(support: LanguageSupport): Extension {
  const { parser } = support.language
  const quick = Object.create(parser, { createParse: { value: (...of: Parameters<Parser['createParse']>) => new Turns(parser.createParse(...of)) } })
  // The first language counts; the rest of the support stays as it is.
  return [language.of(Object.create(support.language, { parser: { value: quick } })), support]
}
