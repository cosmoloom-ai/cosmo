/** Ends the command with `code`; a message goes to standard error as it is. */
export class Exit extends Error {
  constructor(
    readonly code: number,
    message = ''
  ) {
    super(message)
  }
}
