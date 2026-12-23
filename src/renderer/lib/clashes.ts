import type { Clash } from '../../core/conflict_radar'
import type { Range } from '../../core/conflict_radar/footprint'
import type { Tree } from '../../shared/worktrees'
import { t } from './i18n'

/** Files named for each of the other worktrees; the others are counted. */
const MOST = 6

const range = ([from, to]: Range): string => (from === to ? `${from}` : `${from}–${to}`)

function where({ kind, lines }: Clash): string {
  if (lines) return t('radar.lines', { here: range(lines[0]), there: range(lines[1]) })
  return t(kind === 'lines' ? 'radar.same_lines' : `radar.${kind}`)
}

/** In words for a hover: which files a worktree and others both change, and where they meet. */
export function clashTip(clashes: Tree['clashes']): string {
  const stops = clashes.some(({ files }) => files.some(({ kind }) => kind !== 'same_file'))
  return [
    t(stops ? 'radar.title_conflict' : 'radar.title_same'),
    ...clashes.flatMap(({ name, files }) => [
      '', t('radar.with', { name }), ...files.slice(0, MOST).map((file) => `${file.path}: ${where(file)}`), ...(files.length > MOST ? [t('radar.more', { n: files.length - MOST })] : [])
    ])
  ].join('\n')
}
