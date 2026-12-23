/** Letters that are no accented form of an ASCII one. */
const SPELLED: Record<string, string> = { ı: 'i', ß: 'ss', ẞ: 'SS', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', þ: 'th' }

/** Latin letters without their accents, so that a name made from a title keeps them: `Ödeme Girişi` → `Odeme Girisi`. */
export const ascii = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\x00-\x7f]/g, (c) => SPELLED[c] ?? c)
