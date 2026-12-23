/**
 * The workspace, tab, terminal and agent part of the control protocol, as far as it needs no window. The app answers
 * the methods; the `cosmo` command has the words for them.
 *
 * Results are plain records: a method about one thing answers with that thing's record, a list with `{<things>: […]}`.
 * A raw terminal id, run id or workspace folder works wherever a handle does.
 */
export { Handle } from './handles'
export { encodeKeys, keysParam, parseKeys, type KeyPress } from './keys'
export { commandLine, dir, exportTree, geometry, Plan, splitAxis, type Geometry, type PlannedTerminal, type Tree } from './layouts'
export { METHODS } from './methods'
export { Notes, type Annotation, type NotesRecord } from './notes'
export { lastLines, Matcher, read, ReadSource, RECENT_ROWS, type ReadText } from './reads'
export { checkSubscriptions, EVENTS, rollup, status, untilStates, validAgentName, type Status, type Subscription } from './status'
