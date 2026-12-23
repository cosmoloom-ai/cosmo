import { spaced } from '../../../shared/voice'

type TextField = HTMLTextAreaElement | HTMLInputElement

const TYPES = new Set(['text', 'search', ''])
/** A terminal has a text field of its own that takes keys, not words. */
const isTextField = (element: Element | null): element is TextField =>
  element instanceof HTMLTextAreaElement ? !element.closest('.xterm') : element instanceof HTMLInputElement && TYPES.has(element.type)
const takesWords = (element: Element | null): element is HTMLElement =>
  isTextField(element) ? !element.disabled && !element.readOnly : element instanceof HTMLElement && element.isContentEditable

/** Where dictated words go: the field with the keyboard, else the message box on screen. */
export function fieldInUse(): HTMLElement | null {
  if (takesWords(document.activeElement)) return document.activeElement
  const within = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document
  return [...within.querySelectorAll('[data-message-box]')].filter(takesWords).find((box) => box.checkVisibility()) ?? null
}

/** Puts words where the cursor of the field is, as if they had been typed: they can be undone. False when the field is gone. */
export function typeInto(field: HTMLElement, words: string): boolean {
  if (!field.isConnected || !takesWords(field)) return false
  // Whoever went on writing somewhere else keeps the keyboard there.
  const isFree = document.activeElement === field || !takesWords(document.activeElement)
  if (isTextField(field)) {
    const [start, end] = [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length]
    const text = spaced(field.value.slice(0, start), words, field.value.slice(end))
    if (isFree) {
      field.focus()
      if (document.execCommand('insertText', false, text)) return true
    }
    field.setRangeText(text, start, end, 'end')
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
    return true
  }
  field.focus()
  const range = getSelection()?.getRangeAt(0)
  const [before, after] = range ? [range.startContainer.textContent?.slice(0, range.startOffset), range.endContainer.textContent?.slice(range.endOffset)] : []
  return document.execCommand('insertText', false, spaced(before ?? '', words, after ?? ''))
}
