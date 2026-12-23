import path from 'node:path'
import { readJson, updateJson } from '../store'
import { fields, mapOf, strs } from '../util/fields'
import { configDir } from './dir'
import { key } from './workspace_trust'

/**
 * The runs this installation saw running, per workspace, in Cosmo's own settings folder. Run records in a workspace can
 * come with a cloned repository; only the ones listed here were started here, so only those resume by themselves.
 */
interface Ledger {
  workspaces: Record<string, string[]>
}

const file = (): string => path.join(configDir(), 'live-runs.json')
const read = (raw: unknown): Ledger => ({ workspaces: Object.fromEntries(mapOf(strs)(fields(raw).workspaces)) })

/** The runs last seen running in this workspace. */
export const get = (root: string): string[] => readJson(file(), read).workspaces[key(root)] ?? []

/** Note the runs running in this workspace now; none forgets it. */
export function set(root: string, ids: readonly string[]): void {
  updateJson(file(), read, (ledger) => {
    if (ids.length > 0) ledger.workspaces[key(root)] = [...ids]
    else delete ledger.workspaces[key(root)]
  })
}
