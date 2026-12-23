import { describe, expect, it } from 'vitest'
import { errorsText, marksText } from '../../src/core/browser/marks'
import { formatNotes, type Note } from '../../src/core/review_notes'
import type { Mark } from '../../src/shared/browser'
import { messageOf } from '../../src/renderer/features/chat/message'
import { draftFrom, saidOf } from '../../src/renderer/features/chat/said'

const note = (more: Partial<Note>): Note => ({ id: 'n', path: 'src/cart.ts', start: null, line: 4, body: 'Why?', anchor: '', created_at: 0, sent_at: null, resolved: false, ...more })

describe('what the user said', () => {
  it('comes apart as it was put together', () => {
    const message = messageOf('Use the *second* one.\n\nAnd test it.', ['src/cart.ts', '/tmp/a shot.png'], 'Which rule?\nOne or two?')
    expect(saidOf(message)).toEqual({ reply: 'Which rule?\nOne or two?', text: 'Use the *second* one.\n\nAnd test it.', notes: [], files: ['src/cart.ts', '/tmp/a shot.png'] })
    const again = draftFrom(message)
    expect(messageOf(again.text, again.files, again.reply)).toBe(message)
  })

  it('leaves plain words alone', () => {
    for (const text of ['Fix it', 'Look at @src/cart.ts please', '> only a quote', 'a\n\nb', '']) expect(saidOf(text)).toMatchObject({ reply: null, text, notes: [] })
  })

  it('finds the notes on code', () => {
    const batch = formatNotes([note({}), note({ start: 2, body: 'Say "no"\nand C:\\new' }), note({ line: 0, body: 'Split it' })])
    expect(saidOf(`Please look at these.\n\n${batch}`)).toEqual({
      reply: null, text: 'Please look at these.', files: [],
      notes: [{ path: 'src/cart.ts', lines: '4', body: 'Why?' }, { path: 'src/cart.ts', lines: '2-4', body: 'Say "no"\nand C:\\new' }, { path: 'src/cart.ts', lines: '', body: 'Split it' }]
    })
  })

  it('finds what was marked in a page, and its errors', () => {
    const mark = (note: string, components: string[]): Mark => ({
      id: note, note, url: 'http://localhost:5173/cart', size: { device: 'full', width: 900, height: 700 }, picture: '/tmp/m.png',
      element: { selector: '#buy', tag: '<button>', text: 'Buy', rect: { x: 1, y: 2, width: 3, height: 4 }, styles: { color: 'red' }, components, source: components.length ? { file: 'src/cart.tsx', line: 12 } : null }
    })
    const card = (text: string) => ({ icon: 'image' as const, title: '', detail: '', picture: null, text })
    const marks = marksText([mark('Larger\n\nand blue', ['Cart', 'Buy']), mark('Gone', [])])
    const errors = errorsText('http://localhost:5173/', [{ id: 1, level: 'error', text: 'No price', source: 'src/cart.ts:12', count: 2, at: 0 }])
    expect(saidOf(messageOf('Please fix these.', ['src/cart.ts'], null, [card(marks), card(errors)]))).toEqual({
      reply: null, text: 'Please fix these.', notes: [], files: ['src/cart.ts'],
      pages: [
        { url: 'http://localhost:5173/cart', notes: [{ note: 'Larger\n\nand blue', place: 'Cart › Buy, src/cart.tsx:12' }, { note: 'Gone', place: '' }] },
        { url: 'http://localhost:5173/', isErrors: true, notes: [{ note: '"No price" (src/cart.ts:12) ×2', place: '' }] }
      ]
    })
  })
})
