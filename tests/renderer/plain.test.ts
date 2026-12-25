import { expect, it } from 'vitest'
import { plain } from '../../src/renderer/lib/plain'

it('finds a word however it was typed', () => {
  for (const one of ['Donanım', 'DONANIM', 'donanim', 'DONANİM']) expect(plain(one)).toBe('donanim')
  expect(plain('İş akışı')).toBe('is akisi')
  expect(plain('Çözümleme ğüş')).toBe('cozumleme gus')
  expect(plain('C4 context')).toBe('c4 context')
})
