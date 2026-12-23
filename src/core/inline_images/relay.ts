import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { inside } from '../util/paths'
import { kittyChunks, parseCommand } from '../vt/kitty/command'
import { concat, decodeBase64, type ImageProtocol, ImageStream, latin1, sequence, sixelSize, STORAGE_LIMIT_BYTES } from '.'

/**
 * A program's output on its way to the screens that show it, some of them in another process or later: images it left in a
 * file or in shared memory are read here, where the program runs, and go on inside the output. Sixel images that would keep
 * a window busy are left out.
 */
export class ImageRelay {
  private readonly stream = new ImageStream()

  /** What the screens get for `bytes`. A promise only when a file has to be read: what follows must wait for it. */
  relay(bytes: Uint8Array): Uint8Array | Promise<Uint8Array> {
    const parts: (Uint8Array | Promise<Uint8Array>)[] = []
    this.stream.feed(
      bytes,
      (part) => parts.push(part),
      (protocol, body) => parts.push(relayed(protocol, body))
    )
    if (parts.length === 1) return parts[0]!
    return parts.every((part) => part instanceof Uint8Array) ? concat(parts) : Promise.all(parts).then(concat)
  }
}

const NOTHING = new Uint8Array()

function relayed(protocol: ImageProtocol, body: Uint8Array): Uint8Array | Promise<Uint8Array> {
  if (protocol === 'sixel' && !sixelSize(body)) return NOTHING
  if (protocol === 'sixel') return sequence(body)
  if (protocol === 'iterm2') return sequence(withSize(body))
  const { control } = parseCommand(body)
  const medium = control.get('t')
  return medium === 'f' || medium === 't' || medium === 's' ? inlined(body, medium) : sequence(body)
}

/** An iTerm2 image with its size in bytes, which programs may leave out and xterm's image addon wants. */
function withSize(body: Uint8Array): Uint8Array {
  const colon = body.indexOf(0x3a)
  if (colon < 0 || /[=;]size=\d/.test(latin1(body.subarray(0, colon)))) return body
  const padding = body.at(-1) === 0x3d ? (body.at(-2) === 0x3d ? 2 : 1) : 0
  const size = Math.floor(((body.length - colon - 1) * 3) / 4) - padding
  return concat([body.subarray(0, colon), Buffer.from(`;size=${size}`), body.subarray(colon)])
}

/** A command that names a file, with the file's data in it; unchanged when the file may not be read. */
async function inlined(body: Uint8Array, medium: 'f' | 't' | 's'): Promise<Uint8Array> {
  const { control, payload } = parseCommand(body)
  const named = decodeBase64(payload)
  const file = named && (medium === 's' ? sharedMemory(latin1(named)) : await readableFile(Buffer.from(named).toString(), medium === 't'))
  const data = file && (await readImage(file, Number(control.get('O')) || 0, Number(control.get('S')) || STORAGE_LIMIT_BYTES))
  if (!data) return sequence(body)
  // The program leaves these to whoever read them.
  if (medium !== 'f') await fs.unlink(file).catch(() => {})
  for (const key of ['t', 'S', 'O', 'm']) control.delete(key)
  return Buffer.from(kittyChunks([...control].map(([key, value]) => `${key}=${value}`).join(','), data), 'latin1')
}

async function readImage(file: string, from: number, length: number): Promise<Uint8Array | null> {
  const handle = await fs.open(file).catch(() => null)
  if (!handle) return null
  try {
    const { size } = await handle.stat()
    if (size > STORAGE_LIMIT_BYTES) return null
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.max(Math.min(length, size - from), 0)), { position: from })
    return bytesRead ? buffer.subarray(0, bytesRead) : null
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

/** The folders programs put pictures for a terminal in. */
const temporaryFolders = (): string[] => [os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp', '/dev/shm', '/private/tmp'])]

/**
 * The file at `name` when a program may show it: a regular file, no device and (Windows) nothing on the network. One it
 * wants deleted afterwards must be meant for this: in a temporary folder and named so.
 */
async function readableFile(name: string, temporary: boolean): Promise<string | null> {
  if (process.platform === 'win32' ? !/^[a-z]:[\\/]/i.test(name) : !path.isAbsolute(name)) return null
  const real = await fs.realpath(name).catch(() => null)
  if (!real || !(await fs.stat(real).catch(() => null))?.isFile()) return null
  const allowed = temporary
    ? real.includes('tty-graphics-protocol') && temporaryFolders().some((dir) => inside(real, dir))
    : !/^\/(?:proc|sys|dev)\//.test(real) || inside(real, '/dev/shm')
  return allowed ? real : null
}

/** A shared-memory object's file (Linux). */
function sharedMemory(name: string): string | null {
  const plain = name.replace(/^\/+/, '')
  return process.platform === 'linux' && plain && !plain.includes('/') && plain !== '.' && plain !== '..' ? `/dev/shm/${plain}` : null
}
