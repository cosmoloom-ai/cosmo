/**
 * A text to look things up in: small letters without their marks, so that `siparis` finds `Sipariş`. Each letter stays where it was, so a
 * place in it is the same place in the text.
 */
export const folded = (text: string): string => text.replace(/[^\x00-\x7f]/gu, plainLetter).toLowerCase()

function plainLetter(letter: string): string {
  if (letter === 'ı') return 'i'
  const plain = letter.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  return plain.length === letter.length ? plain : letter
}

/** The words of a query, as they are looked for in a folded text. */
export const wordsOf = (query: string): string[] => folded(query).split(/\s+/).filter(Boolean)
