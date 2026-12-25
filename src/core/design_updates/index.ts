/** Brings diagrams, screens and contracts up to date with the code: what is looked at (`code_seen`, `matters`), what is asked (`request`) and what comes of the answer (`answer`). */

export { applyAnswer, type Outcome, writeText } from './answer'
export { type Choices, choicesOf, choose, type Part, PARTS } from './choices'
export { type Change, CodeSeen, isCode } from './code_seen'
export { type Request, requestFor } from './request'
export { forgetUndo, undoable, undoOf } from './undo'
