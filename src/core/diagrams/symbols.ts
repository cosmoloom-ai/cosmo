/** The symbols of engineering drawings, each on a grid of its own: gates, parts of circuits and radios, and marks of processes. Path data with absolute commands. */

import type { Side } from './geometry'
import type { Ink } from './scene/types'

/** A part of a picture, above those before it. */
export interface Layer {
  d: string
  /** A colour, and how strongly it tints the colour of a card. */
  fill?: readonly [color: Ink, alpha: number]
  line?: Ink
  width?: number
}

export interface Symbol {
  w: number
  h: number
  /** A picture in its own colours; nothing else is drawn then. */
  layers?: readonly Layer[]
  /** The body, filled with the colour of a card. */
  body?: string
  /** Lines alone. */
  lines?: string
  /** Filled in the colour of the lines. */
  solid?: string
  /** Letters inside: x, y of their middle, the text. */
  letters?: readonly (readonly [x: number, y: number, text: string])[]
  /** Terminals a line can name. */
  pins?: Readonly<Record<string, readonly [x: number, y: number, side: Side]>>
  /** All lines end here. */
  only?: Side
  /** How far the back of the body is curved in: lines from the left run in below it. */
  hollow?: number
}

const circle = (x: number, y: number, r: number): string => `M${x - r} ${y}A${r} ${r} 0 1 0 ${x + r} ${y}A${r} ${r} 0 1 0 ${x - r} ${y}Z`

/** An antenna whose top is at `x`, as wide as `half` to both sides. */
const horn = (x: number, half: number, deep: number): string => `M${x - half} 2H${x + half}L${x} ${deep}Z`

const AND = 'M1 1H34A21 21 0 0 1 34 43H1Z'
const OR = 'M1 1H18Q42 2 55 22Q42 42 18 43H1Q11 22 1 1Z'
/** The same behind a second curve. */
const XOR = 'M7 1H24Q48 2 61 22Q48 42 24 43H7Q17 22 7 1Z'

export const SYMBOLS: Readonly<Record<string, Symbol>> = {
  // ---- gates
  and: { w: 56, h: 44, body: AND },
  nand: { w: 64, h: 44, body: `${AND}${circle(59.5, 22, 4)}` },
  or: { w: 56, h: 44, body: OR, hollow: 6 },
  nor: { w: 64, h: 44, body: `${OR}${circle(59.5, 22, 4)}`, hollow: 6 },
  xor: { w: 62, h: 44, body: XOR, lines: 'M1 1Q11 22 1 43', hollow: 6 },
  xnor: { w: 70, h: 44, body: `${XOR}${circle(65.5, 22, 4)}`, lines: 'M1 1Q11 22 1 43', hollow: 6 },
  not: { w: 52, h: 44, body: `M1 1L42 22L1 43Z${circle(46.5, 22, 4)}` },
  buffer: { w: 44, h: 44, body: 'M1 1L43 22L1 43Z' },
  'flip-flop': {
    w: 72, h: 80, body: 'M1 1H71V79H1Z', lines: 'M1 53L11 60L1 67',
    letters: [[12, 20, 'D'], [60, 20, 'Q'], [60, 60, 'Q̅']], pins: { D: [0, 20, 'l'], CLK: [0, 60, 'l'], Q: [72, 20, 'r'], 'Q̅': [72, 60, 'r'], S: [36, 0, 't'], R: [36, 80, 'b'] },
  },
  mux: { w: 40, h: 80, body: 'M1 1L39 14V66L1 79Z', letters: [[9, 24, '0'], [9, 56, '1']], pins: { 0: [0, 24, 'l'], 1: [0, 56, 'l'], sel: [20, 7, 't'], out: [40, 40, 'r'] } },
  alu: { w: 60, h: 88, body: 'M1 1L59 23V65L1 87V54L13 44L1 34Z', letters: [[38, 44, 'ALU']], pins: { a: [0, 18, 'l'], b: [0, 70, 'l'], op: [30, 12, 't'], out: [60, 44, 'r'] } },
  adder: { w: 44, h: 44, body: circle(22, 22, 21), lines: 'M13 22H31M22 13V31' },
  comparator: { w: 44, h: 44, body: circle(22, 22, 21), lines: 'M14 18H30M14 26H30' },
  register: { w: 44, h: 80, body: 'M1 1H43V79H1Z', lines: 'M1 57L10 64L1 71', letters: [[10, 40, 'D'], [34, 40, 'Q']], pins: { D: [0, 40, 'l'], Q: [44, 40, 'r'], EN: [22, 0, 't'], CLK: [0, 64, 'l'] } },

  // ---- circuits
  resistor: { w: 76, h: 24, lines: 'M0 12H13L17 3L25 21L33 3L41 21L49 3L57 21L61 12H76', pins: { 1: [0, 12, 'l'], 2: [76, 12, 'r'] } },
  capacitor: { w: 56, h: 34, lines: 'M0 17H24M24 2V32M32 2V32M32 17H56', pins: { 1: [0, 17, 'l'], 2: [56, 17, 'r'] } },
  inductor: { w: 76, h: 22, lines: 'M0 17H12A6.5 7 0 0 1 25 17A6.5 7 0 0 1 38 17A6.5 7 0 0 1 51 17A6.5 7 0 0 1 64 17H76', pins: { 1: [0, 17, 'l'], 2: [76, 17, 'r'] } },
  diode: { w: 60, h: 28, body: 'M20 3V25L40 14Z', lines: 'M0 14H20M40 3V25M40 14H60', pins: { A: [0, 14, 'l'], K: [60, 14, 'r'] } },
  led: { w: 60, h: 40, body: 'M20 15V37L40 26Z', lines: 'M0 26H20M40 15V37M40 26H60M33 11L41 3M37 3H41V7M43 15L51 7M47 7H51V11', pins: { A: [0, 26, 'l'], K: [60, 26, 'r'] } },
  transistor: { w: 56, h: 60, body: circle(28, 30, 23), lines: 'M0 30H18M18 16V44M18 24L38 13V0M18 36L38 47V60', solid: 'M38 47L30 46.5L33.5 40Z', pins: { B: [0, 30, 'l'], C: [38, 0, 't'], E: [38, 60, 'b'] } },
  mosfet: { w: 56, h: 60, body: circle(28, 30, 23), lines: 'M0 42H14M14 17V43M20 14V22M20 26V34M20 38V46M20 18H38V0M20 42H38V60M26 30H38V42', solid: 'M20 30L28 26V34Z', pins: { G: [0, 42, 'l'], D: [38, 0, 't'], S: [38, 60, 'b'] } },
  'op-amp': { w: 72, h: 60, body: 'M10 2V58L60 30Z', lines: 'M0 17H10M0 43H10M60 30H72M15 17H22M15 43H22M18.5 39.5V46.5', pins: { '-': [0, 17, 'l'], '+': [0, 43, 'l'], out: [72, 30, 'r'] } },
  'voltage-source': { w: 52, h: 44, body: circle(26, 22, 20), lines: 'M0 22H6M46 22H52M12 22H19M33 22H40M36.5 18.5V25.5', pins: { '+': [0, 22, 'l'], '-': [52, 22, 'r'] } },
  'current-source': { w: 52, h: 44, body: circle(26, 22, 20), lines: 'M0 22H6M46 22H52M15 22H36M30 16L36 22L30 28', pins: { '+': [0, 22, 'l'], '-': [52, 22, 'r'] } },
  battery: { w: 60, h: 34, lines: 'M0 17H21M21 3V31M27 10V24M33 3V31M39 10V24M39 17H60', pins: { '+': [0, 17, 'l'], '-': [60, 17, 'r'] } },
  ground: { w: 32, h: 26, lines: 'M16 0V9M3 9H29M8 16H24M13 23H19', only: 't' },
  switch: { w: 64, h: 28, body: `${circle(18, 20, 3)}${circle(46, 20, 3)}`, lines: 'M0 20H15M20.5 18L43 5M49 20H64', pins: { 1: [0, 20, 'l'], 2: [64, 20, 'r'] } },
  fuse: { w: 64, h: 20, body: 'M12 2H52V18H12Z', lines: 'M0 10H64', pins: { 1: [0, 10, 'l'], 2: [64, 10, 'r'] } },
  lamp: { w: 52, h: 36, body: circle(26, 18, 16), lines: 'M0 18H10M42 18H52M14.7 6.7L37.3 29.3M37.3 6.7L14.7 29.3', pins: { 1: [0, 18, 'l'], 2: [52, 18, 'r'] } },
  motor: { w: 52, h: 44, body: circle(26, 22, 20), lines: 'M0 22H6M46 22H52M18 30V14L26 24L34 14V30', pins: { 1: [0, 22, 'l'], 2: [52, 22, 'r'] } },
  crystal: { w: 60, h: 34, body: 'M25 3H35V31H25Z', lines: 'M0 17H19M19 6V28M41 6V28M41 17H60', pins: { 1: [0, 17, 'l'], 2: [60, 17, 'r'] } },

  // ---- radio
  antenna: { w: 36, h: 48, body: horn(18, 16, 24), lines: 'M18 2V48', pins: { 1: [18, 48, 'b'] } },
  amplifier: { w: 60, h: 44, body: 'M9 2V42L50 22Z', lines: 'M0 22H9M50 22H60', pins: { in: [0, 22, 'l'], out: [60, 22, 'r'], 'V+': [24, 9, 't'] } },
  mixer: { w: 60, h: 44, body: circle(30, 22, 17), lines: 'M0 22H13M47 22H60M30 39V44M18 10L42 34M42 10L18 34', pins: { in: [0, 22, 'l'], out: [60, 22, 'r'], LO: [30, 44, 'b'] } },
  oscillator: { w: 48, h: 40, body: circle(20, 20, 18), lines: 'M38 20H48M9 20C12 9 17 9 20 20C23 31 28 31 31 20', pins: { out: [48, 20, 'r'] } },
  'low-pass': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M15 13H32L45 30', pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  'high-pass': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M19 30L32 13H49', pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  'band-pass': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M14 30L24 13H40L50 30', pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  'band-stop': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M14 11H23L28 30H36L41 11H50', pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  attenuator: { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64', letters: [[32, 20, 'dB']], pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  splitter: { w: 60, h: 56, body: 'M9 2H51V54H9Z', lines: 'M0 28H22M22 28L38 14H60M22 28L38 42H60', pins: { in: [0, 28, 'l'], 1: [60, 14, 'r'], 2: [60, 42, 'r'] } },
  coupler: { w: 64, h: 50, body: 'M7 2H57V42H7Z', lines: 'M0 14H64M18 32H46V50M25 18L39 28M39 18L25 28', pins: { in: [0, 14, 'l'], out: [64, 14, 'r'], CPL: [46, 50, 'b'] } },
  circulator: { w: 60, h: 48, body: circle(30, 22, 17), lines: 'M0 22H13M47 22H60M30 39V48M20.9 24.5A9.5 9.5 0 1 1 33 31', solid: 'M26.5 32.2L32.4 27.4L34.4 34.2Z', pins: { 1: [0, 22, 'l'], 2: [60, 22, 'r'], 3: [30, 48, 'b'] } },
  isolator: { w: 60, h: 44, body: circle(30, 22, 17), lines: 'M0 22H13M47 22H60M19 22H33', solid: 'M41 22L32 17V27Z', pins: { in: [0, 22, 'l'], out: [60, 22, 'r'] } },
  duplexer: { w: 72, h: 54, body: 'M7 2H65V46H7Z', lines: 'M0 24H7M65 24H72M36 46V54M13 34L18 15H27L32 34M40 34L45 15H54L59 34', pins: { TX: [0, 24, 'l'], ANT: [72, 24, 'r'], RX: [36, 54, 'b'] } },
  'rf-switch': { w: 60, h: 56, body: 'M9 2H51V54H9Z', lines: 'M0 28H18M42 14H60M42 42H60M20 27L39 15', solid: `${circle(20, 28, 2.6)}${circle(41, 14, 2.6)}${circle(41, 42, 2.6)}`, pins: { in: [0, 28, 'l'], 1: [60, 14, 'r'], 2: [60, 42, 'r'] } },
  'phase-shifter': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M33 30L46 13', solid: 'M50 8L48.4 15.6L43 11.4Z', letters: [[21, 20, 'φ']], pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  limiter: { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M13 30H24L40 10H51', pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  termination: { w: 66, h: 40, body: 'M8 10H50V30H8Z', lines: 'M0 20H8M50 20H56M56 9V31M60.5 13V27M65 17V23', letters: [[29, 20, '50 Ω']], pins: { in: [0, 20, 'l'] } },
  detector: { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64M14 20H26M38 20H50M38 12V28', solid: 'M26 12L38 20L26 28Z', pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  synthesizer: { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64', letters: [[32, 20, 'PLL']], pins: { ref: [0, 20, 'l'], out: [64, 20, 'r'] } },
  'frequency-multiplier': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64', letters: [[32, 20, '×N']], pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  'frequency-divider': { w: 64, h: 40, body: 'M7 2H57V38H7Z', lines: 'M0 20H7M57 20H64', letters: [[32, 20, '÷N']], pins: { in: [0, 20, 'l'], out: [64, 20, 'r'] } },
  'iq-modulator': {
    w: 84, h: 68, body: 'M8 2H76V58H8Z', lines: `M0 16H8M0 44H8M76 30H84M46 58V68${circle(46, 30, 13)}M36.8 20.8L55.2 39.2M55.2 20.8L36.8 39.2`, letters: [[19, 16, 'I'], [19, 44, 'Q']],
    pins: { I: [0, 16, 'l'], Q: [0, 44, 'l'], out: [84, 30, 'r'], LO: [46, 68, 'b'] },
  },
  'iq-demodulator': {
    w: 84, h: 68, body: 'M8 2H76V58H8Z', lines: `M0 30H8M76 16H84M76 44H84M38 58V68${circle(38, 30, 13)}M28.8 20.8L47.2 39.2M47.2 20.8L28.8 39.2`, letters: [[65, 16, 'I'], [65, 44, 'Q']],
    pins: { in: [0, 30, 'l'], I: [84, 16, 'r'], Q: [84, 44, 'r'], LO: [38, 68, 'b'] },
  },
  'antenna-array': { w: 92, h: 56, body: [16, 46, 76].map((x) => horn(x, 13, 19)).join(''), lines: 'M16 2V37H76V2M46 2V56', pins: { 1: [46, 56, 'b'] } },
  dac: { w: 68, h: 44, body: 'M8 2H44L60 22L44 42H8Z', lines: 'M0 22H8M60 22H68', letters: [[30, 22, 'DAC']], pins: { in: [0, 22, 'l'], out: [68, 22, 'r'] } },
  adc: { w: 68, h: 44, body: 'M24 2H60V42H24L8 22Z', lines: 'M0 22H8M60 22H68', letters: [[38, 22, 'ADC']], pins: { in: [0, 22, 'l'], out: [68, 22, 'r'] } },

  // ---- marks of processes
  'start-event': { w: 40, h: 40, body: circle(20, 20, 19) },
  'intermediate-event': { w: 40, h: 40, body: circle(20, 20, 19), lines: circle(20, 20, 15.5) },
  'end-event': { w: 40, h: 40, body: circle(20, 20, 18.5) },
  gateway: { w: 52, h: 52, body: 'M26 1L51 26L26 51L1 26Z' },
  'data-object': { w: 40, h: 50, body: 'M1 1H27L39 13V49H1Z', lines: 'M27 1V13H39' },
  port: { w: 18, h: 18, body: 'M1 1H17V17H1Z' },
  commit: { w: 22, h: 22, body: circle(11, 11, 9.5) },
}

/** Path data moved to `x`, `y`, stretched, and turned by quarters around its middle. */
export function placed(d: string, { w, h }: { w: number; h: number }, r: { x: number; y: number; w: number; h: number }, quarters = 0): string {
  const turn = ((quarters % 4) + 4) % 4
  const [across, down] = turn % 2 ? [r.w / h, r.h / w] : [r.w / w, r.h / h]
  const at = (x: number, y: number): string => {
    const [px, py] = turn === 1 ? [h - y, x] : turn === 2 ? [w - x, h - y] : turn === 3 ? [y, w - x] : [x, y]
    return `${num(r.x + px * across)} ${num(r.y + py * down)}`
  }
  let [x, y] = [0, 0]
  return [...d.matchAll(/([MLHVQCAZ])([^MLHVQCAZ]*)/g)].map(([, command, numbers]) => {
    const n = numbers!.match(/-?[\d.]+/g)?.map(Number) ?? []
    if (command === 'Z') return 'Z'
    if (command === 'A') {
      const [rx, ry, , large, sweep] = n as [number, number, number, number, number]
      ;[x, y] = n.slice(-2) as [number, number]
      return `A${num((turn % 2 ? ry : rx) * across)} ${num((turn % 2 ? rx : ry) * down)} 0 ${large} ${sweep} ${at(x, y)}`
    }
    if (command === 'H' || command === 'V') {
      if (command === 'H') x = n[0]!
      else y = n[0]!
      return `L${at(x, y)}`
    }
    const points = Array.from({ length: n.length / 2 }, (_, i) => at(n[2 * i]!, n[2 * i + 1]!))
    ;[x, y] = n.slice(-2) as [number, number]
    return command + points.join(' ')
  }).join('')
}

const num = (v: number): string => String(Math.round(v * 100) / 100)
