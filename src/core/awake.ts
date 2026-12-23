/** Keeping the computer from going to sleep while idle: always, while an agent works, or never. The screen may turn off. */
export type KeepAwake = 'on' | 'agent' | 'off'

/** The system's switch; Electron's `powerSaveBlocker` fits. What it holds ends with the program, crashes included. */
export interface SleepBlocker {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): unknown
}

export class Awake {
  private hold: number | null = null

  constructor(private readonly blocker: SleepBlocker) {}

  /** Whether the computer is kept awake. */
  get held(): boolean {
    return this.hold !== null
  }

  /** To be told when the setting changes, and when the first agent starts to work or the last one stops. */
  update(setting: KeepAwake, agentWorking: boolean): void {
    const wanted = setting === 'on' || (setting === 'agent' && agentWorking)
    if (wanted === this.held) return
    if (this.hold !== null) this.blocker.stop(this.hold)
    this.hold = wanted ? this.blocker.start('prevent-app-suspension') : null
  }
}
