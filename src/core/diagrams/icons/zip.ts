/** Reads a ZIP from outside: its list first, then single files, each checked against its limits before anything is unpacked. */

import type { FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { IconError, Limits } from './types'

const inflateRaw = promisify(zlib.inflateRaw)

export interface ZipEntry {
  name: string
  method: number
  compressed: number
  size: number
  offset: number
  /** A plain file this reader can unpack: no folder, link or encrypted one. */
  readable: boolean
}

const END = 0x06054b50
const END_64 = 0x06064b50
const LOCATOR_64 = 0x07064b50
const ENTRY = 0x02014b50
const LOCAL = 0x04034b50
/** Says "look in the ZIP64 fields". */
const FULL = 0xffffffff
const MAX_LIST_BYTES = 64 * 1024 * 1024

const bad = (what: string): IconError => new IconError('not_zip', what)

async function read(file: FileHandle, at: number, length: number, what: string): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let done = 0
  while (done < length) {
    const { bytesRead } = await file.read(buffer, done, length - done, at + done)
    if (!bytesRead) throw bad(what)
    done += bytesRead
  }
  return buffer
}

const big = (b: Buffer, at: number): number => Number(b.readBigUInt64LE(at))

/** Where the list of files is, and how many it has. */
async function findList(file: FileHandle, fileSize: number): Promise<{ at: number; size: number; count: number }> {
  if (fileSize < 22) throw bad('too short')
  const start = Math.max(0, fileSize - 22 - 65535 - 20)
  const tail = await read(file, start, fileSize - start, 'truncated')
  let end = tail.length - 22
  while (end >= 0 && tail.readUInt32LE(end) !== END) end--
  if (end < 0) throw bad('no end of central directory')
  if (end >= 20 && tail.readUInt32LE(end - 20) === LOCATOR_64) {
    const at = big(tail, end - 12)
    if (at + 56 > fileSize) throw bad('bad zip64 record')
    const record = await read(file, at, 56, 'bad zip64 record')
    if (record.readUInt32LE(0) !== END_64) throw bad('bad zip64 record')
    return { count: big(record, 32), size: big(record, 40), at: big(record, 48) }
  }
  return { count: tail.readUInt16LE(end + 10), size: tail.readUInt32LE(end + 12), at: tail.readUInt32LE(end + 16) }
}

export async function listZip(file: FileHandle): Promise<ZipEntry[]> {
  const fileSize = (await file.stat()).size
  const list = await findList(file, fileSize)
  if (list.count > Limits.ENTRIES) throw new IconError('too_many_entries', String(list.count))
  if (list.size > MAX_LIST_BYTES || list.at + list.size > fileSize) throw bad('truncated central directory')
  const b = await read(file, list.at, list.size, 'truncated central directory')
  const entries: ZipEntry[] = []
  let p = 0
  for (let i = 0; i < list.count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== ENTRY) throw bad('bad central directory')
    const [nameLength, extraLength, commentLength] = [b.readUInt16LE(p + 28), b.readUInt16LE(p + 30), b.readUInt16LE(p + 32)]
    const nameEnd = p + 46 + nameLength
    const next = nameEnd + extraLength + commentLength
    if (next > b.length) throw bad('truncated central directory')
    const flags = b.readUInt16LE(p + 8)
    const method = b.readUInt16LE(p + 10)
    const name = b.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, nameEnd)
    const [size, compressed, offset] = sizes64(b.subarray(nameEnd, nameEnd + extraLength), [
      b.readUInt32LE(p + 24),
      b.readUInt32LE(p + 20),
      b.readUInt32LE(p + 42),
    ])
    const external = b.readUInt32LE(p + 38)
    const unixType = b.readUInt16LE(p + 4) >> 8 === 3 ? (external >>> 16) & 0o170000 : 0
    const plainFile = !name.endsWith('/') && !(external & 0x10) && (unixType === 0 || unixType === 0o100000)
    entries.push({ name, method, compressed, size, offset, readable: plainFile && !(flags & 1) && (method === 0 || method === 8) })
    p = next
  }
  return entries
}

type Sizes = [size: number, compressed: number, offset: number]

/** Sizes that do not fit 32 bits are in an extra field, in this order. */
function sizes64(extra: Buffer, values: Sizes): Sizes {
  if (!values.includes(FULL)) return values
  for (let x = 0; x + 4 <= extra.length; x += 4 + extra.readUInt16LE(x + 2)) {
    if (extra.readUInt16LE(x) !== 1) continue
    let at = x + 4
    const end = Math.min(extra.length, at + extra.readUInt16LE(x + 2))
    return values.map((v) => {
      if (v !== FULL || at + 8 > end) return v
      at += 8
      return big(extra, at - 8)
    }) as Sizes
  }
  return values
}

/** The content of one file, never more than `Limits.ICON_BYTES`. */
export async function readEntry(file: FileHandle, e: ZipEntry): Promise<Buffer> {
  // stored or deflated, a file is never much larger than its content
  if (e.size > Limits.ICON_BYTES || e.compressed > Limits.ICON_BYTES * 2) throw new IconError('too_big', e.name)
  const head = await read(file, e.offset, 30, `truncated: ${e.name}`)
  if (head.readUInt32LE(0) !== LOCAL) throw bad(`bad local header: ${e.name}`)
  const data = await read(file, e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.compressed, `truncated: ${e.name}`)
  const content = e.method === 0 ? data : await inflateRaw(data, { maxOutputLength: Limits.ICON_BYTES })
  if (content.length !== e.size) throw bad(`size mismatch: ${e.name}`)
  return content
}
