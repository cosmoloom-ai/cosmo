/** `memory`: what the agents share; `notes`: the user's own. */
export type NotesOf = 'memory' | 'notes'

export interface NoteInfo {
  /** The file name without `.md`. */
  name: string
  /** From the workspace on. */
  path: string
  /** The first line that says something. */
  summary: string
  /** Unix seconds. */
  modified: number
}
