/** How Cosmo ends: what can go on in the background core does; or every agent and terminal stops; or the core ends, too. */
export type QuitHow = 'leave' | 'stop' | 'completely'

/** Asked before Cosmo ends while something runs. */
export interface QuitQuestion {
  agents: number
  terminals: number
  /** They go on without Cosmo, if the user wants that. */
  goOn: boolean
  /** "Quit completely": nothing goes on. */
  completely: boolean
}
