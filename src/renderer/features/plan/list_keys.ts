import type { SyntheticEvent } from 'react'

/**
 * Gives a list the keyboard. A click on a button gives it to nobody in this app, and a row that is scrolled away is not drawn any more:
 * so the list itself has it, not the row. A field and a menu in the list keep it.
 */
export function takeKeys({ target, currentTarget }: SyntheticEvent<HTMLElement>): void {
  if (!(target as Element).closest('input, [aria-haspopup], [popover]')) currentTarget.focus({ preventScroll: true })
}
