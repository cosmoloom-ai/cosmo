import { encodeBase64, latin1 } from '../../inline_images'

/** A Kitty graphics command: `_G<key>=<value>,…;<base64>`. */
export interface Command {
  control: Control
  payload: Uint8Array
}

export type Control = Map<string, string>

/** `body`: what `ImageStream` took out. */
export function parseCommand(body: Uint8Array): Command {
  const semicolon = body.indexOf(0x3b)
  const end = semicolon < 0 ? body.length : semicolon
  const pairs = latin1(body.subarray(2, end)).split(',').filter(Boolean)
  return { control: new Map(pairs.map((pair) => [pair.slice(0, 1), pair.slice(2)])), payload: body.subarray(end + 1) }
}

/** A key's number, 0 without one. */
export const number = (control: Control, key: string): number => Number.parseInt(control.get(key) ?? '', 10) || 0

/** The most base64 one command carries. */
const CHUNK = 4096

/** A command with `data` as its payload, in as many parts as the protocol asks for. */
export function kittyChunks(control: string, data: Uint8Array): string {
  const text = encodeBase64(data)
  const parts: string[] = []
  for (let at = 0; at === 0 || at < text.length; at += CHUNK) {
    const more = at + CHUNK < text.length ? 1 : 0
    parts.push(`\x1b_G${at ? '' : `${control},`}m=${more};${text.slice(at, at + CHUNK)}\x1b\\`)
  }
  return parts.join('')
}

/** What a command asks cannot be done; the message goes to the program. */
export class Refused extends Error {}
