import type { AgentKind, Protocol } from '../providers'

/**
 * What Cosmo can know of an agent, and do with it: in its terminal, or connected to it. The code asks this table and not for the agent's name; what
 * can change while it runs is in `controls.ts`, how it is started in the catalogue of agents.
 */
export interface Abilities {
  /** Its hooks tell when it is ready, of its turns and of its permission requests. For others the screen does, or their record. */
  hooks: boolean
  /** It draws all the time while it starts, but takes a message as soon as its input box is there. */
  early_composer: boolean
  /** A hook or its record shows each message soon after it took it: one that does not come was lost. */
  confirms: boolean
  /** Its record tells an agent that waits for a tool from one that waits for the model. */
  tells_waits: boolean
  /** Its conversation is a file that Cosmo can cut and copy: it can go back to an earlier message, and it cannot resume without the file. */
  transcript: boolean
  /** It takes a message in the middle of a turn. */
  steers: boolean
  /** Keys that answer its permission prompt: allow once, and no. */
  allow: string
  deny: string
  /** Keys that end its turn and leave it running, one after the other; none: it cannot be interrupted. */
  interrupt: readonly string[]
  /** Keys that end what its own helpers do when its turn is over. */
  stop_helpers: readonly string[]
}

const ESC = '\x1b'
const CTRL_C = '\x03'
const [CTRL_X, CTRL_K] = ['\x18', '\x0b']

/** An agent of which only the terminal is known: Enter picks the first option, which is "allow once" in every dialog we know. */
const TERMINAL: Abilities = {
  hooks: false, early_composer: false, confirms: false, tells_waits: false, transcript: false, steers: true, allow: '\r', deny: ESC, interrupt: [ESC], stop_helpers: []
}

const TABLE: Partial<Record<AgentKind, Partial<Abilities>>> = {
  claude_code: { hooks: true, confirms: true, tells_waits: true, transcript: true, allow: '1', stop_helpers: [CTRL_X + CTRL_K, CTRL_X + CTRL_K] },
  codex: { early_composer: true, confirms: true, tells_waits: true, allow: 'y' },
  // It reads what is typed after its turn, and ends with Ctrl+C.
  ollama: { confirms: true, tells_waits: true, steers: false, interrupt: [] },
  // "esc again to interrupt"
  opencode: { interrupt: [ESC, ESC] },
  opencode2: { interrupt: [ESC, ESC] },
  cursor: { interrupt: [CTRL_C] },
  hermes: { interrupt: [CTRL_C] }
}

/** A connected agent says itself what it does. In the ACP a message in the middle of a turn has no place. */
const connected = (protocol: Protocol): Partial<Abilities> => ({ hooks: true, early_composer: false, confirms: true, tells_waits: true, steers: protocol !== 'acp' })

export const abilitiesOf = (kind: AgentKind, protocol?: Protocol): Abilities => ({ ...TERMINAL, ...TABLE[kind], ...(protocol && connected(protocol)) })
