import fs from 'node:fs'
import zlib from 'node:zlib'

/** The places of the tables read here in WOFF2's list of known tags. */
const TABLES = ['cmap', 'head', 'hhea', 'hmtx'] as const
const GLYF_AND_LOCA = [10, 11]

/** How wide the characters of a WOFF2 font are, in thousandths of an em (a variable font's regular weight). */
export function advances(file: string): Map<number, number> {
  const b = fs.readFileSync(file)
  let at = 48
  const number = (): number => {
    let v = 0
    for (;;) {
      const byte = b[at++]!
      v = v * 128 + (byte & 127)
      if (byte < 128) return v
    }
  }
  const starts: number[] = []
  let start = 0
  for (let i = b.readUInt16BE(12); i > 0; i--) {
    const flags = b[at++]!
    const tag = flags & 63
    if (tag === 63) at += 4
    const length = number()
    const transformed = GLYF_AND_LOCA.includes(tag) ? flags >> 6 !== 3 : flags >> 6 !== 0
    if (transformed && tag < TABLES.length) throw new Error(`${TABLES[tag]} is transformed`)
    starts[tag] = start
    start += transformed ? number() : length
  }
  const font = zlib.brotliDecompressSync(b.subarray(at, at + b.readUInt32BE(20)))
  const [cmap, head, hhea, hmtx] = starts as [number, number, number, number]
  const em = font.readUInt16BE(head + 18)
  const measured = font.readUInt16BE(hhea + 34)
  const width = (glyph: number): number => (font.readUInt16BE(hmtx + 4 * Math.min(glyph, measured - 1)) * 1000) / em

  const out = new Map<number, number>()
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const table = cmap + font.readUInt32BE(cmap + 8 + 8 * i)
    if (font.readUInt16BE(table) !== 4) continue
    const segments = font.readUInt16BE(table + 6) / 2
    const field = (part: number, segment: number): number => table + 14 + 2 * (part * segments + segment) + (part > 0 ? 2 : 0)
    for (let s = 0; s < segments; s++) {
      const [last, first, delta, offset] = [0, 1, 2, 3].map((part) => font.readUInt16BE(field(part, s))) as [number, number, number, number]
      for (let code = first; code <= last && code < 0xffff; code++) {
        const glyph = offset ? font.readUInt16BE(field(3, s) + offset + 2 * (code - first)) : code
        if (glyph) out.set(code, width((glyph + delta) & 0xffff))
      }
    }
  }
  return out
}
