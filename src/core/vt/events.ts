/** What a program reports about itself (OSC 7501). */
export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error'

/** A desktop notification a program asks for (OSC 9, 99, 777). */
export interface TerminalNotification {
  title: string
  body: string
}

/** Where a shell with integration is (OSC 133): at its prompt, reading a command, running it, done with it. */
export interface CommandMark {
  phase: 'prompt' | 'input' | 'running' | 'done'
  exit_code: number | null
}

/** What a program sets on the clipboard (OSC 52); an empty text clears it. The primary selection exists on Linux only. */
export interface ClipboardWrite {
  target: 'clipboard' | 'primary'
  text: string
}

export interface VtEvents {
  /** An answer for the program, to be written to its input. */
  reply: string
  title: string
  /** The folder the shell reports. */
  cwd: string
  bell: void
  clipboard: ClipboardWrite
  /** The progress report as sent (`4;1;50`). */
  progress: string
  notification: TerminalNotification
  command: CommandMark
  status: ProgramState | null
}
