import { api } from '../../../lib/ipc'

/** The bytes of a file from one place to another, asked for in the pieces the main process gives. */
export async function readBytes(root: string, path: string, from = 0, to = Infinity): Promise<Uint8Array<ArrayBuffer>> {
  const first = await api.files.bytes(root, path, from, to)
  const length = Math.max(0, Math.min(to, first.size) - from)
  if (first.bytes.length >= length) return first.bytes
  const all = new Uint8Array(length)
  all.set(first.bytes)
  for (let at = first.bytes.length; at < length;) {
    const { bytes } = await api.files.bytes(root, path, from + at, from + length)
    // It got shorter while it was read.
    if (!bytes.length) return all.slice(0, at)
    all.set(bytes, at)
    at += bytes.length
  }
  return all
}
