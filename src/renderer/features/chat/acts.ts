/** What can be done from a message; a button is there only for what is given. Keep it the same object: every message has it. */
export interface Acts {
  onOpenChanges?: () => void
  /** Goes back to before a message of the user. */
  onRewind?: (seq: number) => void
  onFork?: (seq: number) => void
  /** Sends a message once more that the agent never showed. */
  onSendAgain?: (seq: number) => void
  /** Opens the conversation of a helper, by the tool call that started it. */
  onSubagent?: (tool: string, name: string) => void
  /** The user can answer here: to a message, or to a part of it. */
  canReply?: boolean
}
