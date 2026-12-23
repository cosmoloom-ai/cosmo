/** Whether agents may use the computer, for one session: `live.computer.state`. */
export interface ComputerState {
  /** Agents can use other apps on this system at all. */
  supported: boolean
  /** The user turned it on for this session. */
  allowed: boolean
  /** Its agent uses the computer now, or did a moment ago. */
  using: boolean
  /** What macOS lets Cosmo do; null where the system does not ask. */
  access: { accessibility: boolean; screen: boolean } | null
}

/** Whose agents use the computer now, for the sign over everything. */
export interface ComputerUsers {
  users: { root: string; id: string; title: string }[]
  /** Stops them from everywhere (`Ctrl+Alt+Esc`); null: another app has that key, or the user took it away. */
  key: string | null
}
