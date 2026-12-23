import type { Pos } from '../../../../core/diagrams/model'

/** Something the hand is doing, from the press to the release. */
export interface Drag {
  /** The pointer is at `p` (diagram units). `free`: no snapping (Alt) · `even`: keeps proportions or one axis (Shift). */
  move(p: Pos, keys: { free: boolean; even: boolean }): void
  drop(): void
  /** Puts everything back. */
  cancel(): void
}
