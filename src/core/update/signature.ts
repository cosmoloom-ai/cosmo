import { createPublicKey, verify as verifyBytes, type KeyObject } from 'node:crypto'
import updateKeys from '../../../resources/update-key.pub?raw'

export const SIGNATURE_FILE = 'latest.json.sig'

/** An update that cannot be trusted. The user hears of it after a background check too. */
export class Refused extends Error {
  override name = 'Refused'
}

/**
 * The keys built into the app, out of reach of its environment and files: a manifest must be signed with one of them. With
 * none, nothing is checked. A line that is no key is an error: skipping it could leave no key, and no check at all.
 */
export const builtInKeys = (): KeyObject[] => parseKeys(updateKeys)

/** One Ed25519 public key per line (64 hex digits), any text after it a note; `#` begins a comment. */
export function parseKeys(text: string): KeyObject[] {
  return entries(text).map(({ line, word }) => {
    // All zeros is a placeholder, and a key anyone could sign for.
    if (!/^[0-9a-f]{64}$/i.test(word) || /^0+$/.test(word)) throw new Error(`line ${line}: not an Ed25519 public key (64 hex digits)`)
    return createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(word, 'hex').toString('base64url') } })
  })
}

/** Throws unless one of the signatures (a line of 128 hex digits each) is one of the manifest's exact bytes by one of the keys. */
export function verify(keys: readonly KeyObject[], manifest: Buffer, signature: string): void {
  const signatures = entries(signature).flatMap(({ word }) => (/^[0-9a-f]{128}$/i.test(word) ? Buffer.from(word, 'hex') : []))
  if (signatures.length === 0) throw new Error(`${SIGNATURE_FILE} holds no signature`)
  if (!keys.some((key) => signatures.some((s) => verifyBytes(null, manifest, key, s)))) throw new Error("its manifest is not signed with Cosmo's update key")
}

/** The first word of each line that is neither empty nor a comment. */
function entries(text: string): { line: number; word: string }[] {
  return text
    .replace(/^\uFEFF/, '')
    .split('\n')
    .map((content, i) => ({ line: i + 1, word: content.trim().split(/\s+/)[0]! }))
    .filter(({ word }) => word !== '' && !word.startsWith('#'))
}
