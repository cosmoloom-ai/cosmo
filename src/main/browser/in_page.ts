/** Small functions that run in the page. Each is sent there as text: it can use nothing from outside of itself. */

/** The smallest element that shows this text, one that can be used before one that cannot; `isField`: a label stands for what it names. */
export function byText(wanted: string, isField: boolean): Element | null {
  const plain = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  const want = plain(wanted)
  const usable = 'a, button, input, select, textarea, summary, label, [role], [onclick], [tabindex]'
  let best: Element | null = null
  let score = Infinity
  for (const element of document.querySelectorAll('body *')) {
    const html = element as HTMLElement
    const said = plain(html.innerText)
    const text = said.includes(want) ? said : plain([html.getAttribute('aria-label'), html.getAttribute('placeholder'), html.getAttribute('alt'), html.getAttribute('title')].find((name) => plain(name).includes(want)))
    if (!text || html.getClientRects().length === 0) continue
    // Shorter is nearer; what is inside of something usable stands for it.
    const own = text.length - want.length + (html.matches(usable) ? 0 : html.closest(usable) ? 0.5 : 1000)
    if (own < score || (own === score && best!.contains(html) && html.matches(usable))) [best, score] = [html, own]
  }
  return (isField && !best?.matches('input, textarea, select') && best?.closest('label')?.control) || best
}

/** A number for what the page shows: another one as soon as something in it changes. */
export function traceOf(): number {
  const text = document.body?.innerText ?? ''
  let trace = document.getElementsByTagName('*').length
  for (let i = 0; i < text.length; i++) trace = (trace * 31 + text.charCodeAt(i)) | 0
  return trace
}

/** Puts the middle of an element on screen and says where it is, or what lies over it. `block`: how far it scrolls for that. */
export function pointOf(this: Element, block: 'nearest' | 'center'): { x: number; y: number } | { covered: string } | { hidden: true } {
  this.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' })
  const boxes = [...this.getClientRects()].filter((box) => box.width > 0 && box.height > 0)
  const box = boxes[0]
  if (!box) return { hidden: true }
  const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2
  const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2
  let top = (this.getRootNode() as Document).elementFromPoint(x, y)
  while (top?.shadowRoot && !this.contains(top)) {
    const inner: Element | null = top.shadowRoot.elementFromPoint(x, y)
    if (!inner || inner === top) break
    top = inner
  }
  const isPart = !top || top === this || this.contains(top) || top.contains(this) || (this as HTMLInputElement).labels?.[0]?.contains(top) || top.closest('label')?.control === this
  return isPart ? { x, y } : { covered: (top!.cloneNode(false) as Element).outerHTML.slice(0, 160) }
}

/** Makes a field ready for typing: it has the keyboard and all of its text is selected, or the cursor is at its end. */
export function prepare(this: Element, append: boolean): 'type' | 'done' | 'file' | 'no' {
  const field = this as HTMLInputElement
  if (field.disabled || field.readOnly) return 'no'
  if (field.tagName === 'INPUT' && field.type === 'file') return 'file'
  const isText = field.tagName === 'TEXTAREA' || (field.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|image|hidden)$/.test(field.type))
  if (!isText && !field.isContentEditable) return 'no'
  field.focus()
  if (field.isContentEditable) {
    const range = document.createRange()
    range.selectNodeContents(field)
    if (append) range.collapse(false)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  } else if (append) {
    try {
      field.setSelectionRange(field.value.length, field.value.length)
    } catch {
      // Fields for numbers and mail have no cursor to set.
    }
  } else field.select()
  return 'type'
}

/** Gives a field its value at once, as one chosen from a list or a calendar. False: it has no such value. */
export function choose(this: Element, value: string): boolean | null {
  const field = this as HTMLInputElement
  const tell = (): void => {
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (this instanceof HTMLSelectElement) {
    const want = value.trim().toLowerCase()
    const option = [...this.options].find((one) => one.value === value || one.text.trim().toLowerCase() === want)
    if (!option) return false
    this.value = option.value
    tell()
    return true
  }
  if (this.tagName !== 'INPUT' || !/^(date|time|datetime-local|month|week|color|range)$/.test(field.type)) return null
  // A framework watches the field's own setter; the one of the class reaches past it.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
  if (field.value !== value) return false
  tell()
  return true
}

/** Moves what can be scrolled around the element, or what is in the middle of the page. */
export function scroll(this: Element, to: 'up' | 'down' | 'top' | 'bottom' | 'here'): number {
  if (to === 'here') {
    this.scrollIntoView({ block: 'center', behavior: 'instant' })
    return Math.round(scrollY)
  }
  let at: Element | null = this === document.documentElement ? document.elementFromPoint(innerWidth / 2, innerHeight / 2) : this
  while (at && !(at.scrollHeight > at.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(at).overflowY))) at = at.parentElement
  at ??= document.scrollingElement!
  const step = at.clientHeight * 0.85
  at.scrollTo({ top: to === 'top' ? 0 : to === 'bottom' ? at.scrollHeight : at.scrollTop + (to === 'down' ? step : -step), behavior: 'instant' })
  return Math.round(at.scrollTop)
}

export function nameOf(this: Element): string {
  const html = this as HTMLElement
  const name = html.getAttribute('aria-label') ?? (html as HTMLInputElement).labels?.[0]?.innerText ?? html.getAttribute('placeholder') ?? html.innerText ?? ''
  const flat = name.replace(/\s+/g, ' ').trim()
  return flat ? (flat.length > 60 ? `${flat.slice(0, 60)}…` : flat) : html.tagName.toLowerCase()
}
