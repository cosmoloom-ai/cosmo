/** The symbols of engineering drawings, each on a grid of its own: gates, parts of a circuit, of a plant and of a flat. Path data with absolute commands. */

import type { Side } from './geometry'

export interface Symbol {
  w: number
  h: number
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

const AND = 'M1 1H34A21 21 0 0 1 34 43H1Z'
const OR = 'M1 1H18Q42 2 55 22Q42 42 18 43H1Q11 22 1 1Z'
/** The same behind a second curve. */
const XOR = 'M7 1H24Q48 2 61 22Q48 42 24 43H7Q17 22 7 1Z'
const VESSEL = (w: number, h: number): string => `M1 12Q${w / 2} -10 ${w - 1} 12V${h - 12}Q${w / 2} ${h + 10} 1 ${h - 12}Z`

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

  // ---- plants
  tank: { w: 64, h: 80, body: VESSEL(64, 80) },
  pump: { w: 52, h: 52, body: `M12 40L4 51H48L40 40Z${circle(26, 24, 22)}`, lines: 'M13 7L48 24L13 41' },
  valve: { w: 52, h: 30, body: 'M1 1V29L51 1V29Z' },
  'control-valve': { w: 52, h: 56, body: 'M1 27V55L51 27V55ZM12 16A14 14 0 0 1 40 16Z', lines: 'M26 41V16' },
  'heat-exchanger': { w: 60, h: 56, body: circle(30, 28, 27), lines: 'M0 28H16L24 14L36 42L44 28H60' },
  reactor: { w: 64, h: 92, body: VESSEL(64, 92), lines: 'M32 1V60M18 56V64L46 56V64Z' },
  'distillation-column': { w: 44, h: 124, body: VESSEL(44, 124), lines: 'M1 28H32M12 42H43M1 56H32M12 70H43M1 84H32M12 98H43' },
  compressor: { w: 52, h: 48, body: circle(26, 24, 23), lines: 'M13 5L47 15M13 43L47 33' },
  filter: { w: 48, h: 48, body: 'M1 1H47V47H1Z', lines: 'M1 47L10 38M15 33L22 26M27 21L34 14M39 9L47 1' },
  mixer: { w: 68, h: 32, body: 'M1 1H67V31H1Z', lines: 'M1 1L23 31L45 1L67 31M1 31L23 1L45 31L67 1' },

  // ---- marks of processes
  'start-event': { w: 40, h: 40, body: circle(20, 20, 19) },
  'intermediate-event': { w: 40, h: 40, body: circle(20, 20, 19), lines: circle(20, 20, 15.5) },
  'end-event': { w: 40, h: 40, body: circle(20, 20, 18.5) },
  gateway: { w: 52, h: 52, body: 'M26 1L51 26L26 51L1 26Z' },
  'data-object': { w: 40, h: 50, body: 'M1 1H27L39 13V49H1Z', lines: 'M27 1V13H39' },
  inventory: { w: 56, h: 50, body: 'M28 2L55 48H1Z', letters: [[28, 33, 'I']] },
  port: { w: 18, h: 18, body: 'M1 1H17V17H1Z' },
  commit: { w: 22, h: 22, body: circle(11, 11, 9.5) },
  milestone: { w: 28, h: 28, body: 'M14 1L27 14L14 27L1 14Z' },

  // ---- flats: 50 units are a metre
  wall: { w: 200, h: 10, solid: 'M0 0H200V10H0Z' },
  door: { w: 45, h: 45, body: 'M3 45V3A42 42 0 0 1 45 45Z', lines: 'M0 45H45' },
  window: { w: 60, h: 10, body: 'M0 1H60V9H0Z', lines: 'M0 5H60' },
  staircase: { w: 50, h: 140, body: 'M1 1H49V139H1Z', lines: 'M1 15H49M1 29H49M1 43H49M1 57H49M1 71H49M1 85H49M1 99H49M1 113H49M1 127H49M25 130V10M19 18L25 10L31 18' },
  desk: { w: 80, h: 40, body: 'M1 1H79V39H1Z', lines: 'M28 7H52V18H28ZM30 24H50' },
  table: { w: 80, h: 60, body: 'M9 1H71A8 8 0 0 1 79 9V51A8 8 0 0 1 71 59H9A8 8 0 0 1 1 51V9A8 8 0 0 1 9 1Z' },
  chair: { w: 26, h: 28, body: 'M3 7H23V25A2 2 0 0 1 21 27H5A2 2 0 0 1 3 25Z', lines: 'M1 7V3A2 2 0 0 1 3 1H23A2 2 0 0 1 25 3V7Z' },
  sofa: { w: 100, h: 44, body: 'M5 1H95A4 4 0 0 1 99 5V39A4 4 0 0 1 95 43H5A4 4 0 0 1 1 39V5A4 4 0 0 1 5 1Z', lines: 'M13 43V13H87V43M50 13V43' },
  bed: { w: 80, h: 105, body: 'M4 1H76A3 3 0 0 1 79 4V101A3 3 0 0 1 76 104H4A3 3 0 0 1 1 101V4A3 3 0 0 1 4 1Z', lines: 'M8 8H36V26H8ZM44 8H72V26H44ZM1 38H79' },
  wardrobe: { w: 90, h: 30, body: 'M1 1H89V29H1Z', lines: 'M1 29L89 1M1 1L89 29' },
  kitchen: { w: 140, h: 32, body: 'M1 1H139V31H1Z', lines: `M12 7H40V25H12ZM26 7V25M96 1V31${circle(107, 10, 4)}${circle(124, 10, 5)}${circle(107, 22, 5)}${circle(124, 22, 4)}` },
  toilet: { w: 22, h: 34, body: 'M2 1H20V10H2ZM11 10C22 10 21 33 11 33C1 33 0 10 11 10Z' },
  washbasin: { w: 34, h: 26, body: 'M1 1H33V13A16 12 0 0 1 1 13Z', lines: `${circle(17, 13, 2)}M17 1V7` },
  bathtub: { w: 85, h: 40, body: 'M1 1H84V39H1Z', lines: `M12 6H70A9 9 0 0 1 79 15V25A9 9 0 0 1 70 34H12A7 7 0 0 1 5 27V13A7 7 0 0 1 12 6Z${circle(68, 20, 2)}` },
  plant: { w: 28, h: 28, body: circle(14, 14, 13), lines: 'M14 14L14 3M14 14L24 10M14 14L21 23M14 14L7 23M14 14L4 10' },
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
