/** A short name for a text (FNV-1a, 64 bits). Folders and addresses are named by it, so it stays the same for good. */
export function digest(text: string): string {
  let high = 0xcbf29ce4
  let low = 0x84222325
  // The prime is 2^40 + 0x1b3: two halves of 32 bits stay exact in a number.
  for (const byte of Buffer.from(text)) {
    low = (low ^ byte) >>> 0
    const product = low * 0x1b3
    high = (Math.imul(high, 0x1b3) + Math.floor(product / 0x100000000) + (low << 8)) >>> 0
    low = product >>> 0
  }
  return high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0')
}
