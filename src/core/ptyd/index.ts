import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configDir } from '../config/dir'
import { fields, num, str } from '../util/fields'

/**
 * The background core: a small process of its own (`main.ts`) that runs agents and the terminals of shells, so that they go on when the
 * window closes, the app quits or is updated. The app connects to it (`client`) over a local socket only this user can open.
 */

/** Goes up when an app and a core with different numbers could not work together. Each number has a folder of its own. */
export const PROTOCOL = 3

/** A session of the core. */
export interface SessionInfo {
  /** The id of the run or the terminal it was started for. */
  key: string
  pid: number
  /** The program as the app named it. */
  program: string
  cwd: string
  /** Unix milliseconds. */
  started: number
  /** How its program ended; null while it runs. */
  exited: boolean | null
  /** What the app noted about it. */
  meta: Record<string, unknown>
  /** How many show it now. */
  attached: number
  /** Its program is no terminal's: Cosmo talks with it line by line (`Wire`). */
  wire: boolean
}

/** How to reach the core of a folder (`ptyd.json`, for this user only). */
export interface CoreInfo {
  pid: number
  protocol: number
  /** Cosmo's version. */
  version: string
  /** Who knows it may give orders. */
  token: string
  endpoint: string
}

/** `COSMO_PTYD_DIR`, or a folder with Cosmo's settings. */
export const defaultDir = (): string => process.env.COSMO_PTYD_DIR || path.join(configDir(), 'ptyd', `v${PROTOCOL}`)

export const infoFile = (dir: string): string => path.join(dir, 'ptyd.json')

/** The core that was started last in `dir`, as it wrote it down; it may be gone. */
export function readInfo(dir: string): CoreInfo | null {
  try {
    const { pid, protocol, version, token, endpoint } = fields(JSON.parse(fs.readFileSync(infoFile(dir), 'utf8')))
    return { pid: num(pid), protocol: num(protocol), version: str(version), token: str(token), endpoint: str(endpoint) }
  } catch {
    return null
  }
}

/** sockaddr_un holds about 104 bytes on macOS, 108 on Linux. */
const MAX_SOCKET_PATH = 100

/** A socket no other core has: a file in `dir`, or in a temporary folder when that path is too long for one; a pipe on Windows. */
export function newEndpoint(dir: string): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\cosmo-core-${crypto.randomBytes(16).toString('hex')}`
  const name = `core-${crypto.randomBytes(4).toString('hex')}.sock`
  const own = `cosmo-${process.geteuid!()}`
  const places = [dir, path.join(os.tmpdir(), own), path.join('/tmp', own)].map((place) => path.join(place, name))
  return places.find((file) => Buffer.byteLength(file) < MAX_SOCKET_PATH) ?? places.at(-1)!
}
