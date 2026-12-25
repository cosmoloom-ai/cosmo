import type { Choices } from '../core/design_updates/choices'

export type { Choices, Part } from '../core/design_updates/choices'

/** What a project has Cosmo bring up to date by itself. */
export interface UpdateChoices extends Choices {
  /** Only in a project the user trusts, on this computer. */
  can: boolean
}

export interface UpdateState {
  /** An agent holds the documents against the code now. */
  running: boolean
  /** Contracts and pages of screens that were changed and can be taken back, by their files from the project on. */
  undoable: string[]
}
