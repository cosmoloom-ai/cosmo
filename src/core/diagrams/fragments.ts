/** Combined fragments of a sequence diagram: messages next to each other that say the same `data.fragment` form one box. */

export interface Operand<T> {
  /** `alt is paid`, `else`. */
  text: string
  messages: T[]
}

/** Messages of one box, or of none (`null`). An `alt` has an operand for each `else`. */
export interface FragmentRun<T> {
  operands: [Operand<T>, ...Operand<T>[]] | null
  messages: T[]
}

/** What starts a further operand of a box. */
const NEXT_OPERAND: Record<string, string> = { alt: 'else', par: 'and', critical: 'option' }

/** `alt [is paid]` → `alt` and `is paid`. */
export function splitFragment(text: string): { keyword: string; condition: string } {
  const [, keyword = '', rest = ''] = /^(\S*)\s*([\s\S]*)$/.exec(text.trim())!
  return { keyword, condition: rest.trim().replace(/^\[([\s\S]*)\]$/, '$1') }
}

const keywordOf = (text: string): string => splitFragment(text).keyword.toLowerCase()

/** The messages in their order, cut where a box begins or ends. */
export function fragmentRuns<T>(messages: readonly T[], fragmentOf: (message: T) => string | null | undefined): FragmentRun<T>[] {
  const runs: FragmentRun<T>[] = []
  for (const m of messages) {
    const text = fragmentOf(m)?.trim() ?? ''
    const run = runs.at(-1)
    const last = run?.operands?.at(-1)
    if (run && text === (last?.text ?? '')) {
      run.messages.push(m)
      last?.messages.push(m)
    } else if (run?.operands && NEXT_OPERAND[keywordOf(run.operands[0].text)] === keywordOf(text)) {
      run.messages.push(m)
      run.operands.push({ text, messages: [m] })
    } else {
      runs.push({ operands: text ? [{ text, messages: [m] }] : null, messages: [m] })
    }
  }
  return runs
}
