/** Words that come in piece by piece, each text under its own name, until the agent says it whole. */
export type Live = Record<string, { thought: boolean; text: string }>

/** Stands where pieces were missed. */
const MISSED = ' … '

/** The same after a time when nobody listened. */
export const withGaps = (live: Live): Live => (
  Object.fromEntries(Object.entries(live).map(([key, one]) => [key, one.text.endsWith(MISSED) ? one : { ...one, text: one.text + MISSED }]))
)
