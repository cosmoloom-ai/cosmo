/** A text to look things up by: small letters without their marks, so that `donanim` finds `Donanım`. */
export const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i')
