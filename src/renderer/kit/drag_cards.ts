import type { PointerEvent } from 'react'

/** So far the pointer moves before a press becomes a drag. */
const START_PX = 5
/** This near its edge a column scrolls by itself. */
const EDGE = 48

/**
 * Drags cards between the columns of the board (`[data-column]`, with a `[data-cards]` list in it). While it lasts only styles change: a
 * copy of the card follows the pointer, and a line shows where it would go; where the cards have an order of their own (`sorted`) the column
 * is marked instead (`data-over`). `drop` says where it went.
 */
export function dragCards<Column extends string>(event: PointerEvent<HTMLElement>, picked: ReadonlySet<string>, drop: (ids: string[], to: Column, before: string | null) => void, sorted = false): void {
  const card = (event.target as HTMLElement).closest<HTMLElement>('[data-task]')
  if (event.button !== 0 || !card || (event.target as HTMLElement).closest('button')) return
  const board = event.currentTarget
  const id = card.dataset.task!
  const [x, y] = [event.clientX, event.clientY]
  const box = card.getBoundingClientRect()
  let ghost: HTMLElement | null = null
  let line: HTMLElement | null = null
  let over: HTMLElement | null = null
  let to: { status: Column; before: string | null } | null = null
  let last = { x, y }
  let frame = 0
  let scrolling = 0
  const ids = picked.has(id) ? [...board.querySelectorAll<HTMLElement>('[data-task]')].map((one) => one.dataset.task!).filter((one) => picked.has(one)) : [id]
  const moved = (): HTMLElement[] => [...board.querySelectorAll<HTMLElement>('[data-task]:not([data-ghost])')].filter((one) => ids.includes(one.dataset.task!))

  const begin = (): void => {
    ghost = card.cloneNode(true) as HTMLElement
    ghost.dataset.ghost = ids.length > 1 ? String(ids.length) : ''
    ghost.style.width = `${box.width}px`
    ghost.style.left = `${box.left}px`
    ghost.style.top = `${box.top}px`
    line = document.createElement('div')
    line.dataset.dropline = ''
    board.append(ghost)
    for (const one of moved()) one.dataset.dragged = ''
    board.dataset.dragging = ''
  }
  const place = (): void => {
    frame = 0
    if (!ghost || !line) return
    ghost.style.transform = `translate(${last.x - x}px, ${last.y - y}px) rotate(1deg)`
    const column = [...board.querySelectorAll<HTMLElement>('[data-column]')].find((one) => {
      const { left, right } = one.getBoundingClientRect()
      return last.x >= left && last.x < right
    })
    const { left, right } = board.getBoundingClientRect()
    const aside = last.x < left + EDGE ? -1 : last.x > right - EDGE ? 1 : 0
    if (over !== (column ?? null)) {
      delete over?.dataset.over
      over = column ?? null
      if (over && sorted) over.dataset.over = ''
    }
    if (!column) {
      to = null
      line.remove()
      return
    }
    const list = column.querySelector<HTMLElement>('[data-cards]')!
    const cards = [...list.querySelectorAll<HTMLElement>(':scope > [data-task]')].filter((one) => !ids.includes(one.dataset.task!))
    const next = cards.find((one) => {
      const { top, height } = one.getBoundingClientRect()
      return last.y < top + height / 2
    })
    to = { status: column.dataset.column as Column, before: sorted ? null : (next?.dataset.task ?? null) }
    if (sorted) line.remove()
    else if (line.nextElementSibling !== (next ?? null) || line.parentElement !== list) list.insertBefore(line, next ?? null)
    const { top, bottom } = list.getBoundingClientRect()
    const by = last.y < top + EDGE ? -1 : last.y > bottom - EDGE ? 1 : 0
    cancelAnimationFrame(scrolling)
    if (by || aside) {
      scrolling = requestAnimationFrame(() => {
        const before = list.scrollTop + board.scrollLeft
        list.scrollTop += by * 9
        board.scrollLeft += aside * 9
        if (list.scrollTop + board.scrollLeft !== before) place()
      })
    }
  }
  const onMove = (next: globalThis.PointerEvent): void => {
    last = { x: next.clientX, y: next.clientY }
    if (!ghost) {
      if (Math.hypot(last.x - x, last.y - y) < START_PX) return
      begin()
      card.setPointerCapture(event.pointerId)
    }
    frame ||= requestAnimationFrame(place)
  }
  const end = (keep: boolean, isHeld = false): void => {
    removeEventListener('pointermove', onMove)
    removeEventListener('pointerup', onUp)
    removeEventListener('pointercancel', onCancel)
    removeEventListener('keydown', onKey, true)
    cancelAnimationFrame(frame)
    cancelAnimationFrame(scrolling)
    if (!ghost) return
    if (keep && frame) place()
    ghost.remove()
    line?.remove()
    delete over?.dataset.over
    for (const one of moved()) delete one.dataset.dragged
    delete board.dataset.dragging
    // The click that ends a drag opens nothing. After Escape it comes only when the button is let go.
    addEventListener('click', stop, { capture: true, once: true })
    if (isHeld) addEventListener('pointerup', noMoreClick, { once: true })
    else noMoreClick()
    if (keep && to) drop(ids, to.status, to.before)
  }
  const stop = (click: Event): void => click.stopPropagation()
  const noMoreClick = (): void => void setTimeout(() => removeEventListener('click', stop, true))
  const onUp = (): void => end(true)
  const onCancel = (): void => end(false)
  const onKey = (key: KeyboardEvent): void => {
    if (key.key !== 'Escape' || !ghost) return
    key.preventDefault()
    key.stopPropagation()
    end(false, true)
  }
  addEventListener('pointermove', onMove)
  addEventListener('pointerup', onUp)
  addEventListener('pointercancel', onCancel)
  addEventListener('keydown', onKey, true)
}

/** The card the keyboard goes to from `from`: up and down in a column, left and right to the nearest column with cards. */
export function neighbour(columns: readonly (readonly { id: string }[])[], from: string | null, key: string): string | null {
  const at = columns.findIndex((cards) => cards.some(({ id }) => id === from))
  if (at < 0) return columns.find((cards) => cards.length > 0)?.[0]?.id ?? null
  const row = columns[at]!.findIndex(({ id }) => id === from)
  if (key === 'ArrowDown' || key === 'ArrowUp') return columns[at]![row + (key === 'ArrowDown' ? 1 : -1)]?.id ?? null
  const step = key === 'ArrowRight' ? 1 : -1
  for (let next = at + step; next >= 0 && next < columns.length; next += step) {
    const cards = columns[next]!
    if (cards.length) return cards[Math.min(row, cards.length - 1)]!.id
  }
  return null
}
