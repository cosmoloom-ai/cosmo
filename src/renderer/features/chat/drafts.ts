import { useSyncExternalStore } from 'react'
import type { SessionKey } from '../../../shared/session'
import type { DraftCard } from './cards'

/** What the user is writing to a session: it stays when they look at another one, and when Cosmo starts again. */
export interface Draft {
  text: string
  /** Files and pictures that go with it, by their path. */
  files: string[]
  /** What it answers to, quoted above it when it is sent. */
  reply: string | null
  /** What was marked in the task's browser. */
  cards: DraftCard[]
}
const EMPTY: Draft = { text: '', files: [], reply: null, cards: [] }

const nameOf = ({ root, id }: SessionKey): string => `draft ${root} ${id}`
const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()

function read(name: string): Draft {
  let draft = drafts.get(name)
  if (!draft) {
    const saved = localStorage.getItem(name)
    drafts.set(name, (draft = saved ? { ...EMPTY, ...(JSON.parse(saved) as Partial<Draft>) } : EMPTY))
  }
  return draft
}

export const draftOf = (key: SessionKey): Draft => read(nameOf(key))
const isEmpty = ({ text, files, reply, cards }: Draft): boolean => !text && files.length === 0 && reply === null && cards.length === 0

export function setDraft(key: SessionKey, change: Partial<Draft>): void {
  const name = nameOf(key)
  const draft = { ...read(name), ...change }
  drafts.set(name, draft)
  if (isEmpty(draft)) localStorage.removeItem(name)
  else localStorage.setItem(name, JSON.stringify(draft))
  for (const listener of listeners) listener()
}

/** Puts text into a session's message box, after what is there: a quote, a note, a message that did not arrive. */
export function addToDraft(key: SessionKey, text: string): void {
  const { text: before } = draftOf(key)
  setDraft(key, { text: before.trim() ? `${before.trimEnd()}\n\n${text}` : text })
}
/** Answers a message: it stands above the box, and is quoted when the answer is sent. */
export function replyTo(key: SessionKey, text: string): void {
  setDraft(key, { reply: text })
  focusBox()
}
/** Gives the message box on screen the keyboard, once a menu that had it is gone. */
export const focusBox = (): void => void requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-message-box]')?.focus())
export const addFiles = (key: SessionKey, paths: readonly string[]): void => setDraft(key, { files: [...new Set([...draftOf(key).files, ...paths])] })
export const addCard = (key: SessionKey, card: DraftCard): void => setDraft(key, { cards: [...draftOf(key).cards, card] })
/** Empties the box and gives what was in it, to put back if it could not be sent. */
export function takeDraft(key: SessionKey): Draft {
  const draft = draftOf(key)
  setDraft(key, EMPTY)
  return draft
}
/** Puts a draft back that was not sent, before anything written meanwhile. */
export function putBack(key: SessionKey, { text, files, reply, cards = [] }: Omit<Draft, 'cards'> & Partial<Draft>): void {
  const now = draftOf(key)
  setDraft(key, { text: [text, now.text].filter(Boolean).join('\n\n'), files: [...files, ...now.files], reply: reply ?? now.reply, cards: [...cards, ...now.cards] })
}

export const useDraft = (key: SessionKey): Draft => useSyncExternalStore((listener) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}, () => draftOf(key))
