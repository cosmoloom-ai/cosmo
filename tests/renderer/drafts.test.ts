import { beforeEach, expect, it, vi } from 'vitest'

const saved = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, text: string) => void saved.set(name, text), removeItem: (name: string) => void saved.delete(name) })
const { addToDraft, draftOf, putBack, setDraft, takeDraft } = await import('../../src/renderer/features/chat/drafts')
const [one, two] = [{ root: '/shop', id: 'one' }, { root: '/shop', id: 'two' }]
beforeEach(() => [one, two].forEach(takeDraft))

it('belong to one session each, and outlive the window (A8)', () => {
  setDraft(one, { text: 'For one' })
  addToDraft(two, 'For two')
  expect([one, two].map((key) => draftOf(key).text)).toEqual(['For one', 'For two'])
  expect(saved.size).toBe(2)
})

it('come back when they could not be sent, before what was written meanwhile (A8)', () => {
  setDraft(one, { text: 'Lost?', files: ['/a.png'], reply: 'Which?' })
  const taken = takeDraft(one)
  expect(draftOf(one)).toMatchObject({ text: '', files: [], reply: null })
  setDraft(one, { text: 'More', files: ['/b.png'] })
  putBack(one, taken)
  expect(draftOf(one)).toMatchObject({ text: 'Lost?\n\nMore', files: ['/a.png', '/b.png'], reply: 'Which?' })
})

it('leave nothing behind when they are taken (F10)', () => {
  setDraft(one, { text: 'For one' })
  takeDraft(one)
  expect(saved.size).toBe(0)
})
