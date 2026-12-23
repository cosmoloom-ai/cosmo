import type { NumOrStr } from '../model'
import type { Span, Tokens } from './tokens'

/** The value of a parameter or generic, null when it is not known. */
export type Values = (name: string) => number | null

const PRECEDENCE = new Map([['<<', 1], ['>>', 1], ['+', 2], ['-', 2], ['*', 3], ['/', 3], ['%', 3], ['mod', 3], ['**', 4]])
/** Enough for any real one, and few enough that nested brackets cannot exhaust the stack. */
const MAX_OPERANDS = 256

/** The value of a constant expression of Verilog or VHDL; null when it is not one, or a name in it is not known. */
export function evaluate(tokens: Tokens, [from, to]: Span, values: Values): number | null {
  let at = from
  let operands = 0

  const expression = (lowest: number): number | null => {
    let left = operand()
    while (left !== null && at < to) {
      const operator = tokens.at(at).toLowerCase()
      const precedence = PRECEDENCE.get(operator)
      if (!precedence || precedence < lowest) break
      at++
      const right = expression(precedence + 1)
      left = right === null ? null : apply(operator, left, right)
    }
    return left
  }

  const operand = (): number | null => {
    if (at >= to || ++operands > MAX_OPERANDS) return null
    const token = tokens.at(at++)
    if (token === '(') return closed(expression(1))
    if (token === '+') return operand()
    if (token === '-') return negative(expression(4))
    if (token === '$clog2' && tokens.at(at++) === '(') {
      const n = closed(expression(1))
      return n === null ? null : n <= 1 ? 0 : Math.ceil(Math.log2(n))
    }
    return literal(token) ?? (tokens.at(at) === '(' ? null : values(token))
  }

  const closed = (value: number | null): number | null => (at < to && tokens.at(at++) === ')' ? value : null)

  const value = expression(1)
  return value !== null && at === to && Number.isFinite(value) ? value : null
}

const negative = (value: number | null): number | null => (value === null ? null : -value)

function apply(operator: string, a: number, b: number): number {
  switch (operator) {
    case '+':
      return a + b
    case '-':
      return a - b
    case '*':
      return a * b
    case '/':
      return Math.trunc(a / b)
    case '**':
      return a ** b
    case '<<':
      return a * 2 ** b
    case '>>':
      return Math.floor(a / 2 ** b)
    default:
      return a % b
  }
}

const RADIX: Record<string, number> = { b: 2, o: 8, d: 10, h: 16 }

/** `32`, `1_000`, `8'hFF`, `16#FF#`. */
function literal(token: string): number | null {
  const plain = token.replaceAll('_', '')
  if (/^\d+$/.test(plain)) return Number(plain)
  const based = /^\d*'s?([bodh])([\da-f]+)$/i.exec(plain) ?? /^(\d+)#([\da-f]+)#$/i.exec(plain)
  if (!based) return null
  const value = parseInt(based[2]!, RADIX[based[1]!.toLowerCase()] ?? Number(based[1]))
  return Number.isNaN(value) ? null : value
}

/** The bits of a range such as `[W-1:0]`: a number, else the name that says it (`W`), else null. */
export function rangeWidth(tokens: Tokens, left: Span, right: Span, values: Values): NumOrStr | null {
  const [a, b] = [evaluate(tokens, left, values), evaluate(tokens, right, values)]
  if (a !== null && b !== null) return Math.abs(a - b) + 1
  const high = b === 0 ? left : a === 0 ? right : null
  if (!high || tokens.at(high[1] - 2) !== '-' || tokens.at(high[1] - 1) !== '1') return null
  return tokens.text([high[0], high[1] - 2]) || null
}
