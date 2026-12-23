import { flat, type Work, WORK_GROUPS } from '../../../shared/work'

const isIn = (cwd: string, folder: string): boolean => cwd === folder || cwd.startsWith(`${folder}/`) || cwd.startsWith(`${folder}\\`)

/** The sessions in a checkout, the one that needs the user most first. Those in worktrees below the main folder are not in that. */
export const workIn = (work: readonly Work[], root: string, folder: string, others: readonly string[] = []): Work[] =>
  flat(work).filter((one) => !one.mission && one.root === root && isIn(one.cwd, folder) && !others.some((other) => other.length > folder.length && isIn(one.cwd, other)))
    .toSorted((a, b) => WORK_GROUPS.indexOf(a.group) - WORK_GROUPS.indexOf(b.group) || b.since - a.since)
