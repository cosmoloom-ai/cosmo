import { promisify } from 'node:util'
import zlib from 'node:zlib'

const inflate = promisify(zlib.inflate)
const deflate = promisify(zlib.deflate) as (data: Uint8Array) => Promise<Buffer>

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** Channels by colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 }

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  out.set(data, 8)
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** The top left `width` × `height` of a PNG with 8 bits a channel; one that is not larger, or of another kind, comes back as it is. */
export async function cropPng(png: Buffer, width: number, height: number): Promise<Buffer> {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  const data: Buffer[] = []
  for (let at = 8; at + 12 <= png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  }
  const header = Buffer.from(png.subarray(16, 29))
  const [w, h, bits, channels, interlaced] = [header.readUInt32BE(0), header.readUInt32BE(4), header[8], CHANNELS[header[9]!], header[12]]
  const [toW, toH] = [Math.min(w, width), Math.min(h, height)]
  if (bits !== 8 || !channels || interlaced || (toW === w && toH === h)) return png
  const rows = await inflate(Buffer.concat(data))
  const [from, to] = [1 + w * channels, 1 + toW * channels]
  const cut = Buffer.alloc(to * toH)
  // The filter of a row looks only to the left and up, so what is left of it stays right without decoding.
  for (let y = 0; y < toH; y++) rows.copy(cut, y * to, y * from, y * from + to)
  header.writeUInt32BE(toW, 0)
  header.writeUInt32BE(toH, 4)
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', await deflate(cut)), chunk('IEND', Buffer.alloc(0))])
}
