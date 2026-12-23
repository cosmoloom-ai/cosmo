import { CELL, COLOR_16, COLOR_256, COLOR_MODE, CODE_MASK, COMBINED } from '../cells'
import type { Line } from '../xterm'
import { type KittyPlacement, placementCells } from './image'

/**
 * Images shown through text: a program writes the character U+10EEEE where a part of the image goes. Its colour is the
 * image's id, up to three combining marks say which row and column of the image it is.
 */
const PLACEHOLDER = 0x10eeee

/** The combining marks that stand for the numbers from 0, as the protocol lists them (ranges in hexadecimal). */
const MARKS =
  '305 30d-30e 310 312 33d-33f 346 34a-34c 350-352 357 35b 363-36f 483-487 592-595 597-599 59c-5a1 5a8-5a9 5ab-5ac 5af 5c4 610-617 657-65b ' +
  '65d-65e 6d6-6dc 6df-6e2 6e4 6e7-6e8 6eb-6ec 730 732-733 735-736 73a 73d 73f-741 743 745 747 749-74a 7eb-7f1 7f3 816-819 81b-823 825-827 ' +
  '829-82d 951 953-954 f82-f83 f86-f87 135d-135f 17dd 193a 1a17 1a75-1a7c 1b6b 1b6d-1b73 1cd0-1cd2 1cda-1cdb 1ce0 1dc0-1dc1 1dc3-1dc9 ' +
  '1dcb-1dcc 1dd1-1de6 1dfe 20d0-20d1 20d4-20d7 20db-20dc 20e1 20e7 20e9 20f0 2cef-2cf1 2de0-2dff a66f a67c-a67d a6f0-a6f1 a8e0-a8f1 aab0 ' +
  'aab2-aab3 aab7-aab8 aabe-aabf aac1 fe20-fe26 10a0f 10a38 1d185-1d189 1d1aa-1d1ad 1d242-1d244'

const numbers = new Map<number, number>()
for (const range of MARKS.split(' ')) {
  const [from, to] = range.split('-').map((code) => Number.parseInt(code, 16)) as [number, number?]
  for (let code = from; code <= (to ?? from); code++) numbers.set(code, numbers.size)
}

/** A cell that shows a part of an image. */
export interface Placeholder {
  x: number
  image: number
  /** 0: any placement of the image. */
  placement: number
  /** The part, in cells of the placement. */
  row: number
  column: number
}

/** The number in a packed colour: a palette index or a full colour. */
function colorNumber(word: number): number {
  const mode = word & COLOR_MODE
  return mode === COLOR_16 || mode === COLOR_256 ? word & 0xff : mode ? word & 0xffffff : 0
}

/** The cells of a row that show images. What a cell leaves out goes on from the one before it. */
export function* placeholders(line: Line): Generator<Placeholder> {
  let before: (Placeholder & { low: number; high: number }) | null = null
  for (let x = 0; x < line.length; x++) {
    const content = line._data[x * CELL]!
    const text = content & COMBINED ? line._combined[x]! : ''
    if ((text ? text.codePointAt(0) : content & CODE_MASK) !== PLACEHOLDER) {
      before = null
      continue
    }
    const [, row, column, high] = [...text].map((char) => numbers.get(char.codePointAt(0)!))
    const low = colorNumber(line._data[x * CELL + 1]!)
    const underline = line._extendedAttrs[x]?.underlineColor ?? -1
    const placement: number = underline === -1 ? 0 : colorNumber(underline)
    const joins: boolean =
      before?.low === low &&
      before.placement === placement &&
      (row ?? before.row) === before.row &&
      (column ?? before.column + 1) === before.column + 1 &&
      (high ?? before.high) === before.high
    const at: { row: number; column: number; high: number } = joins
      ? { row: before!.row, column: before!.column + 1, high: before!.high }
      : { row: row ?? 0, column: column ?? 0, high: high ?? 0 }
    before = { x, image: at.high * 0x1000000 + low, placement, low, ...at }
    yield before
  }
}

/** A rectangle in pixels. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * What the cell at `row`, `column` of a placement shows: the image is fitted into the placement's cells and centred. `source`
 * is the part of the image, `at` where it goes in the cell; null: nothing of it falls there.
 */
export function placeholderPart(p: KittyPlacement, row: number, column: number, cell: readonly [number, number]): { source: Rect; at: Rect } | null {
  const size = placementCells(p, cell)
  const [boxWidth, boxHeight] = [size.columns * cell[0], size.rows * cell[1]]
  const { width, height } = p.image
  const scale = Math.min(boxWidth / width, boxHeight / height)
  // The image's place seen from this cell.
  const left = (boxWidth - width * scale) / 2 - column * cell[0]
  const top = (boxHeight - height * scale) / 2 - row * cell[1]
  const at = { x: Math.max(left, 0), y: Math.max(top, 0), width: 0, height: 0 }
  at.width = Math.min(left + width * scale, cell[0]) - at.x
  at.height = Math.min(top + height * scale, cell[1]) - at.y
  if (at.width <= 0 || at.height <= 0) return null
  return { source: { x: (at.x - left) / scale, y: (at.y - top) / scale, width: at.width / scale, height: at.height / scale }, at }
}
