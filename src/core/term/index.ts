/**
 * Terminals: a program (a shell, an agent) and its emulator, in this process or in the background core (`ptyd`), where it goes on when
 * the app ends. `TermSession` is one of them. It answers from memory, tells what happens (`on`), and shows itself to windows (`attach`).
 */
export type { SessionInfo } from '../ptyd'
export { type Activity, screenAsks, titleActivity } from './activity'
export {
  attachKept,
  attachKeptListed,
  backgroundAttached,
  keptLiveCount,
  keptSessions,
  killAll,
  liveCount,
  localLiveCount,
  quitCompletely,
  resumeWire,
  setBackground,
  setBackgroundDir,
  setTheme,
  spawnKept,
  spawnWire,
  warmBackground
} from './background'
export { quotePaths } from './quote'
export { startSize, TermSession } from './session'
export type { TerminalEvents } from './terminal'
export type { Viewer } from './viewer'
export type { ViewMessage } from '../vt/view'
