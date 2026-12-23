/** The first of `AppleLanguages` in macOS' binary global preferences, read without starting a program. */
export function readPreferredLanguage(plist: Buffer): string | null {
  if (plist.toString('latin1', 0, 8) !== 'bplist00') return null
  const trailer = plist.length - 32
  const [offsetSize, refSize] = [plist[trailer + 6]!, plist[trailer + 7]!]
  const root = Number(plist.readBigUInt64BE(trailer + 16))
  const table = Number(plist.readBigUInt64BE(trailer + 24))
  const offset = (object: number): number => plist.readUIntBE(table + object * offsetSize, offsetSize)

  /** The kind, length and start of the content of an object. */
  const open = (object: number): { kind: number; count: number; at: number } => {
    const at = offset(object)
    const marker = plist[at]!
    if ((marker & 15) !== 15) return { kind: marker >> 4, count: marker & 15, at: at + 1 }
    const size = 1 << (plist[at + 1]! & 15)
    return { kind: marker >> 4, count: plist.readUIntBE(at + 2, size), at: at + 2 + size }
  }
  const text = (object: number): string | null => {
    const { kind, count, at } = open(object)
    if (kind === 5) return plist.toString('latin1', at, at + count)
    if (kind === 6) return Buffer.from(plist.subarray(at, at + count * 2)).swap16().toString('utf16le')
    return null
  }
  const ref = (at: number, i: number): number => plist.readUIntBE(at + i * refSize, refSize)

  const dict = open(root)
  if (dict.kind !== 13) return null
  for (let i = 0; i < dict.count; i++) {
    if (text(ref(dict.at, i)) !== 'AppleLanguages') continue
    const languages = open(ref(dict.at, dict.count + i))
    return languages.kind === 10 && languages.count > 0 ? text(ref(languages.at, 0)) : null
  }
  return null
}
