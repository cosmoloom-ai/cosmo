/** What stands in the boxes that are more than a title, measured: their sizes and their drawings both use it. */

import { layoutOf, textToFields } from '../packets'
import { BODY, BODY_LH, CODE, PAD, SUB, TITLE, TITLE_LH } from './fonts'
import type { Rect, Side } from './geometry'
import type { Node, Size } from './model'
import { lookOf, symbolOf } from './shapes'
import { width, wrap } from './text'

const clamp = (v: number, min: number, max: number): number => Math.round(Math.min(max, Math.max(min, v)))
const linesOf = (text: string | null | undefined, w: number, most: number): string[] => (text?.trim() ? wrap(text.trim(), BODY, w, most) : [])
const short = (values: readonly string[], most: number): string[] => (values.length > most ? [...values.slice(0, most - 1), `… +${values.length - most + 1}`] : [...values])

// ---- symbols ---------------------------------------------------------------

/** Quarters an engineer turned the symbol by, 0 to 3. */
export const quartersOf = (n: Node): number => ((Math.round((n.data.rotation ?? 0) / 90) % 4) + 4) % 4

export interface Terminal {
  name: string
  x: number
  y: number
  side: Side
}

const AROUND: readonly Side[] = ['t', 'r', 'b', 'l']

/** The terminals of a symbol as it is turned, from its corner. */
export function turnedPins(n: Node): Terminal[] {
  const symbol = symbolOf(n.type)
  const turn = quartersOf(n)
  return Object.entries(symbol?.pins ?? {}).map(([name, [x, y, side]]) => {
    const { w, h } = symbol!
    const [px, py] = turn === 1 ? [h - y, x] : turn === 2 ? [w - x, h - y] : turn === 3 ? [y, w - x] : [x, y]
    return { name, x: px, y: py, side: AROUND[(AROUND.indexOf(side) + turn) % 4]! }
  })
}

export interface SymbolBox extends Size {
  /** Where the symbol itself is, from the corner of the box. */
  core: Rect
  words: string[]
  /** A second line: 10 kΩ. */
  value: string | null
  /** Where the words stand: below, or where no line ends. */
  text: { x: number; y: number; w: number; align: 'left' | 'center' | 'right' }
}

const NAME = { ...TITLE, size: 11.5 }
export const NAME_LH = 15

/** A symbol and its name. What flows through it does so in the middle of the box, so that lines between symbols run straight. */
export function symbolBox(n: Node): SymbolBox {
  const symbol = symbolOf(n.type)!
  const [sw, sh] = quartersOf(n) % 2 ? [symbol.h, symbol.w] : [symbol.w, symbol.h]
  if (lookOf(n.type)?.silent) {
    const { w, h } = n.data.size ?? { w: sw, h: sh }
    return { w, h, core: { x: 0, y: 0, w, h }, words: [], value: null, text: { x: 0, y: 0, w: 0, align: 'center' } }
  }
  const words = n.label.trim() ? wrap(n.label, NAME, Math.max(110, sw), 2) : []
  const value = n.data.value || n.data.technology || null
  const high = words.length * NAME_LH + (value ? 14 : 0)
  const wide = Math.min(160, Math.ceil(Math.max(0, ...words.map((l) => width(l, NAME)), value ? width(value, SUB) : 0)) + 4)
  const pins = turnedPins(n)
  const isFree = (side: Side): boolean => !pins.some((pin) => pin.side === side)
  if (high && !isFree('b') && isFree('t') && (pins.every((pin) => pin.side === 'b') || !(isFree('r') || isFree('l')))) {
    // Above: something leads in from below, and at its sides an antenna sends and a mixer has its signals.
    const w = Math.max(sw, wide)
    const beside = pins.filter((pin) => pin.side !== 'b')
    const axis = beside.length ? beside.reduce((sum, pin) => sum + pin.y, 0) / beside.length : undefined
    const h = axis === undefined ? high + 4 + sh : 2 * Math.max(high + 4 + axis, sh - axis)
    const y = axis === undefined ? high + 4 : h / 2 - axis
    return { w, h, core: { x: (w - sw) / 2, y, w: sw, h: sh }, words, value, text: { x: 0, y: y - high - 4, w, align: 'center' } }
  }
  if (high && !isFree('b') && (isFree('r') || isFree('l'))) {
    const h = Math.max(sh, high)
    const isRight = isFree('r')
    const core = { x: isRight ? 0 : wide + 6, y: (h - sh) / 2, w: sw, h: sh }
    return { w: sw + 6 + wide, h, core, words, value, text: { x: isRight ? sw + 6 : 0, y: (h - high) / 2, w: wide, align: isRight ? 'left' : 'right' } }
  }
  const through = new Set(pins.map((pin) => pin.y))
  const axis = through.size === 1 && isFree('t') && isFree('b') ? pins[0]!.y : sh / 2
  const half = Math.max(axis, sh - axis + (high ? 4 + high : 0))
  const w = Math.max(sw, wide)
  return { w, h: 2 * half, core: { x: (w - sw) / 2, y: half - axis, w: sw, h: sh }, words, value, text: { x: 0, y: half - axis + sh + 4, w, align: 'center' } }
}

// ---- sheets ----------------------------------------------------------------

export interface Sheet extends Size {
  keyword: string
  title: string[]
  body: string[]
  rows: string[]
}

/** «requirement» 1.2, its name, what it says, and rows. */
export function sheetOf(n: Node): Sheet {
  const look = lookOf(n.type)
  const rows = short([...(n.data.elements ?? []), ...(n.data.values ?? [])], 14)
  const least = typeof look?.w === 'number' ? look.w : 200
  const w = clamp(Math.max(...rows.map((row) => width(row, CODE)), 0) + 2 * PAD + 4, least, 340)
  const title = wrap(n.label, TITLE, w - 2 * PAD, 2)
  const body = linesOf(n.description, w - 2 * PAD, 5)
  const keyword = [look?.keyword && `«${look.keyword}»`, n.data.number].filter(Boolean).join(' ')
  return { w, keyword, title, body, rows, h: (keyword ? 21 : 8) + title.length * TITLE_LH + 8 + (body.length ? body.length * BODY_LH + 10 : 0) + (rows.length ? rows.length * 18 + 8 : 0) }
}

// ---- messages in bytes -----------------------------------------------------

export interface PacketTable extends Size {
  /** Right ends of the numbers, left ends of the rest: place, type, name, byte order, note. */
  columns: number[]
  rows: string[][]
  /** Rows there was no room for. */
  more: number
  bytes: string
}

const ROW_H = 20
const MOST_ROWS = 32

/** The fields of a message as a table: where each lies, its type, its name, its byte order and what it is. */
export function packetTable(n: Node): PacketTable {
  const { fields, size } = layoutOf(textToFields((n.data.fields ?? []).join('\n')))
  const all = fields.map(({ offset, type, name, endian, note }) => [offset, type, name, endian === 'little' ? 'LE' : endian === 'big' ? 'BE' : '–', note])
  const rows = all.slice(0, MOST_ROWS)
  const widest = (at: number, most: number): number => Math.min(most, Math.ceil(Math.max(0, ...rows.map((row) => width(row[at]!, at === 4 ? BODY : CODE)))))
  const [place, type, name, note] = [Math.max(14, widest(0, 90)), Math.max(30, widest(1, 110)), Math.max(40, widest(2, 150)), widest(4, 190)]
  const columns = [PAD + place, PAD + place + 14]
  columns.push(columns[1]! + type + 14)
  columns.push(columns[2]! + name + 14)
  columns.push(columns[3]! + 20 + 12)
  const inner = columns[note ? 4 : 3]! + (note || 20) + PAD
  const w = clamp(Math.max(inner, width(n.label, TITLE) + 110), 230, 640)
  return { w, h: 34 + Math.max(1, rows.length) * ROW_H + 8 + (all.length > rows.length ? ROW_H : 0), columns, rows, more: all.length - rows.length, bytes: size }
}

// ---- cards of a board ------------------------------------------------------

export const CARD_W = 220

export interface BoardCard extends Size {
  title: string[]
  body: string[]
  /** Tags in rows. */
  tags: string[][]
  owner: string | null
}

export const tagWidth = (tag: string): number => Math.min(CARD_W - 24, width(tag, { size: 10, bold: true }) + 12)

export function boardCard(n: Node): BoardCard {
  const inner = CARD_W - 24
  const title = wrap(n.label, TITLE, inner, 3)
  const body = linesOf(n.description, inner, 4)
  const tags: string[][] = []
  let room = 0
  for (const tag of (n.data.elements ?? []).slice(0, 8)) {
    const w = tagWidth(tag)
    if (w > room) {
      tags.push([])
      room = inner
    }
    tags.at(-1)!.push(tag)
    room -= w + 4
  }
  const owner = n.data.owner || null
  return { w: CARD_W, title, body, tags, owner, h: 20 + title.length * TITLE_LH + (body.length ? 4 + body.length * BODY_LH : 0) + tags.length * 22 + (owner ? 20 : 0) }
}

// ---- boxes of one kind of diagram ------------------------------------------

/** A height unit of a rack. */
export const UNIT_H = 26
export const RACK_W = 300
/** A cycle of an instruction, and the room for its name. */
export const CYCLE_W = 46
export const INSTRUCTION_W = 130
/** The band of a participant in a choreography. */
export const BAND_H = 24

const fit = (n: Node, font: { size: number; bold?: boolean }, room: number, min: number, max: number): number => clamp(width(n.label, font) + room, min, max)

const same = (types: readonly string[], size: (n: Node) => Size): Record<string, (n: Node) => Size> => Object.fromEntries(types.map((type) => [type, size]))

const OWN: Readonly<Record<string, (n: Node) => Size>> = {
  ...same(['card', 'story', 'user-step'], boardCard),
  ...same(['server-unit', 'switch-unit', 'patch-panel', 'storage-unit', 'firewall-unit', 'ups', 'pdu', 'shelf', 'blank-panel'], (n) => ({ w: RACK_W, h: UNIT_H * clamp(n.data.units ?? 1, 1, 42) })),
  packet: packetTable,
  connector: () => ({ w: 44, h: 44 }),
  object: (n) => ({ w: fit(n, TITLE, 36, 130, 260), h: 48 }),
  'choreography-task': (n) => ({ w: 190, h: 2 * BAND_H + Math.max(48, 20 + TITLE_LH * wrap(n.label, TITLE, 170, 3).length) }),
  instruction: (n) => ({ w: INSTRUCTION_W + CYCLE_W * (Math.max(1, n.data.cycle ?? 1) - 1 + Math.max(1, n.data.stages?.length ?? 0)), h: 32 }),
  heading: (n) => ({ w: fit(n, { size: 22, bold: true }, 8, 40, 760), h: 34 }),
  button: (n) => ({ w: fit(n, TITLE, 36, 72, 320), h: 36 }),
  'text-field': () => ({ w: 240, h: 58 }),
  dropdown: () => ({ w: 240, h: 58 }),
  checkbox: (n) => ({ w: fit(n, { size: 12 }, 30, 60, 320), h: 24 }),
  toggle: (n) => ({ w: fit(n, { size: 12 }, 48, 70, 340), h: 26 }),
  image: () => ({ w: 200, h: 130 }),
  'item-list': (n) => ({ w: 260, h: 8 + 34 * Math.max(3, n.data.elements?.length ?? 0) }),
  'nav-bar': (n) => ({ w: clamp(width(n.label, TITLE) + 60 + (n.data.elements ?? []).reduce((sum, one) => sum + width(one, BODY) + 24, 0), 320, 900), h: 46 }),
  panel: () => ({ w: 240, h: 140 }),
}

/** The size of a box that is drawn by itself; null for all others. */
export const ownSize = (n: Node): Size | null => (Object.hasOwn(OWN, n.type) ? OWN[n.type]!(n) : symbolOf(n.type) ? symbolBox(n) : lookOf(n.type)?.form === 'sheet' ? sheetOf(n) : null)
