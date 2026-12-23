import type { IMarker } from '@xterm/headless'
import { concat, decodeBase64, imageSize, MAX_DIMENSION, STORAGE_LIMIT_BYTES } from '../../inline_images'
import { type Control, number, Refused } from './command'

/** Pixels as a program sent them. */
export interface Pixels {
  width: number
  height: number
  /** 24: RGB, 32: RGBA, 100: PNG. */
  format: number
  /** The data is compressed (zlib). */
  compressed: boolean
  data: Uint8Array
}

/** A step in making the frames of an animation. Taken one after the other they give every frame as it is now. */
export type FrameEdit = {
  /** The frame it changes, from 1 (the image itself). */
  frame: number
  /** The step makes this frame: as a copy of frame `base`, or (0) filled with `background` (RGBA). */
  made: { base: number; background: number } | null
  /** Where in the frame it draws. */
  x: number
  y: number
  /** Replace what is there instead of drawing over it. */
  replace: boolean
} & ({ kind: 'pixels'; pixels: Pixels } | { kind: 'copy'; from: number; from_x: number; from_y: number; width: number; height: number })

export interface KittyImage extends Pixels {
  id: number
  /** The program's own number for it, 0 without one. */
  number: number
  /** How long each frame of an animation is shown, in milliseconds (0: not at all). The first is the image itself. */
  gaps: number[]
  edits: FrameEdit[]
  /** `loading`: runs, and waits at the last frame for more. `loops`: 0 for ever. `frame`: the one shown while stopped, from 1. */
  animation: { state: 'stopped' | 'loading' | 'running'; loops: number; frame: number }
  /** Changes with the pixels: a key for drawn copies. */
  version: number
}

export interface KittyPlacement {
  image: KittyImage
  /** The program's id for it, 0 without one. */
  id: number
  /** Where it is; null for one shown through placeholder characters. */
  at: { marker: IMarker; column: number } | { parent: KittyPlacement; rows: number; columns: number } | null
  /** Size in cells; 0: as large as the image is. */
  columns: number
  rows: number
  /** The part of the image shown (0 for the size: to its end), in its pixels. */
  source: { x: number; y: number; width: number; height: number }
  /** Pixels into the first cell. */
  offset: { x: number; y: number }
  /** Below the text when negative. */
  z: number
  screen: 'normal' | 'alternate'
}

/** The pixels a command brought. Throws `Refused` when they cannot be shown. */
export function pixels(control: Control, parts: Uint8Array[]): Pixels {
  // Files were read where the program runs; what is left could not be.
  if ((control.get('t') ?? 'd') !== 'd') throw new Refused('EBADF: the image cannot be read')
  const decoded = parts.map(decodeBase64)
  if (!decoded.every((part) => part !== null)) throw new Refused('EINVAL: invalid data')
  const data = concat(decoded)
  const format = number(control, 'f') || 32
  const compressed = control.get('o') === 'z'
  let [width, height] = [number(control, 's'), number(control, 'v')]
  if (format === 100) {
    if (!compressed) [width, height] = imageSize(data) ?? [0, 0]
  } else if (format !== 24 && format !== 32) throw new Refused('EINVAL: unsupported format')
  if (width <= 0 || height <= 0 || width > MAX_DIMENSION || height > MAX_DIMENSION) throw new Refused('EINVAL: invalid dimensions')
  if (!data.length || (format !== 100 && !compressed && data.length < (width * height * format) / 8)) throw new Refused('EINVAL: insufficient image data')
  if (data.length > STORAGE_LIMIT_BYTES) throw new Refused('ENOMEM: image too large')
  return { width, height, format, compressed, data }
}

type Cell = readonly [width: number, height: number]

/** The size of a placement in pixels: its cells, or the image's own size, keeping the ratio when only one side is given. */
export function placementPixels(p: KittyPlacement, [cellWidth, cellHeight]: Cell): { width: number; height: number } {
  const width = Math.max(Math.min(p.source.width || p.image.width, p.image.width - p.source.x), 1)
  const height = Math.max(Math.min(p.source.height || p.image.height, p.image.height - p.source.y), 1)
  const [w, h] = [p.columns * cellWidth - p.offset.x, p.rows * cellHeight - p.offset.y]
  if (p.columns && p.rows) return { width: w, height: h }
  if (p.columns) return { width: w, height: Math.round((w * height) / width) }
  if (p.rows) return { width: Math.round((h * width) / height), height: h }
  return { width, height }
}

/** The cells a placement covers. */
export function placementCells(p: KittyPlacement, cell: Cell): { columns: number; rows: number } {
  const { width, height } = placementPixels(p, cell)
  return {
    columns: p.columns || Math.max(Math.ceil((width + p.offset.x) / cell[0]), 1),
    rows: p.rows || Math.max(Math.ceil((height + p.offset.y) / cell[1]), 1)
  }
}

/** A placement's first cell, the row from the top of the history; null for one shown through placeholder characters. */
export function placementOrigin(p: KittyPlacement): { row: number; column: number } | null {
  if (!p.at) return null
  if ('marker' in p.at) return { row: p.at.marker.line, column: p.at.column }
  const parent = placementOrigin(p.at.parent)
  return parent && { row: parent.row + p.at.rows, column: parent.column + p.at.columns }
}

/** The keys that say what a placement shows and how large. */
export function placementKeys(p: KittyPlacement): string {
  const { source: s, offset: o } = p
  const keys = { i: p.image.id, p: p.id, c: p.columns, r: p.rows, x: s.x, y: s.y, w: s.width, h: s.height, X: o.x, Y: o.y, z: p.z }
  const parent = p.at && 'parent' in p.at ? { P: p.at.parent.image.id, Q: p.at.parent.id, H: p.at.columns, V: p.at.rows } : {}
  return Object.entries({ ...keys, ...parent }).filter(([, value]) => value).map(([key, value]) => `${key}=${value}`).join(',')
}
