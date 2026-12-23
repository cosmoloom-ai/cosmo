import { sessionChanges } from './changes'
import { type LineTotals, sumLineTotals } from './line_kinds'

export { isGeneratedPath, isTestPath, type Lines, LineTotals, sumLineTotals } from './line_kinds'

/** Everything from `mergeBase` to the working tree, untracked files too; null when git cannot say. */
export const lineTotals = (cwd: string, mergeBase: string): Promise<LineTotals | null> => sessionChanges(cwd, mergeBase).then(sumLineTotals, () => null)
