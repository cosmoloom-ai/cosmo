import type { Commit } from '../../../core/git'
import styles from './git.module.css'
import type { RowLines } from './graph_lines'

export const COMMIT_ROW = 32
const MID = COMMIT_ROW / 2
const LANE = 12
/** Columns that are drawn: a repository with more branches side by side keeps room for what the commits say. */
const MOST = 10

/** How many columns the graph of some commits takes. */
export const lanesWide = (commits: readonly Commit[]): number => Math.min(MOST, commits.reduce((most, { lane, through }) => Math.max(most, lane + 1, (through.at(-1) ?? 0) + 1), 1))

const x = (lane: number): number => 8 + Math.min(lane, MOST - 1) * LANE
const colour = (lane: number): string => `var(--lane${lane % 4})`
const Line = ({ from, d }: { from: number; d: string }) => <path d={d} stroke={colour(from)} strokeWidth={1.5} fill="none" />
/** From the top of the row to `to` further down, with a bend when the column changes. */
const down = (from: number, to: number, start: number, end: number): string =>
  from === to ? `M${x(from)} ${start}V${end}` : `M${x(from)} ${start}C${x(from)} ${(start + end) / 2} ${x(to)} ${(start + end) / 2} ${x(to)} ${end}`

/** The lines and the dot of a commit's row. */
export function Graph({ commit: { lane, parent_lanes, parents }, lines: { into, past, fold }, width }: { commit: Commit; lines: RowLines; width: number }) {
  const isMerge = parents.length > 1
  return (
    <svg className={styles.graph} width={8 + width * LANE} height={COMMIT_ROW} aria-hidden>
      {past.map((from) => <Line key={from} from={from} d={down(from, from, 0, COMMIT_ROW)} />)}
      {into.map((from) => <Line key={from} from={from} d={down(from, lane, 0, MID)} />)}
      {fold.map((from) => <Line key={from} from={from} d={down(from, lane, 0, COMMIT_ROW)} />)}
      {parent_lanes.map((to) => <Line key={`p${to}`} from={to} d={down(lane, to, MID, COMMIT_ROW)} />)}
      <circle cx={x(lane)} cy={MID} r={isMerge ? 3 : 3.5} fill={isMerge ? 'var(--sheet)' : colour(lane)} stroke={colour(lane)} strokeWidth={1.5} />
    </svg>
  )
}
