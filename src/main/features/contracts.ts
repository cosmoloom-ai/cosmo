import fsp from 'node:fs/promises'
import path from 'node:path'
import * as contracts from '../../core/contracts'
import { reason } from '../../core/util/paths'
import type { ContractFile, ContractInfo } from '../../shared/contracts'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { why } from '../text'

const HOLDS_CONTRACTS = /^contracts(\/|$)|^[^/]+\.(ya?ml|json)$/i

/** The API contracts of the project, read to be shown. */
export const contractsFeature = (app: App) => {
  const follow = (root: string, changed: () => void, rel: string | null = null): (() => void) =>
    app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => {
      if ((domain === 'design' || domain === 'git') && (!ids.length || ids.some((id) => (rel ? id === rel || rel.startsWith(`${id}/`) : HOLDS_CONTRACTS.test(id))))) changed()
    })
  /** What reading a file came to, for as long as it stays the same. */
  const readable = new Map<string, { stamp: string; ok: boolean }>()
  const canRead = async (file: string): Promise<boolean> => {
    const stamp = await fsp.stat(file).then(({ mtimeMs, size }) => `${mtimeMs} ${size}`, () => '')
    const known = readable.get(file)
    if (known?.stamp === stamp) return known.ok
    const ok = await contracts.read(file).then(() => true, () => false)
    readable.set(file, { stamp, ok })
    return ok
  }
  return {
    live: {
      list: snapshot<string, ContractFile[]>((root) => contracts.list(app.workspaces.get(root).root), follow),
      /** Those that cannot be read as contracts: they say so before somebody opens them. */
      broken: snapshot<string, string[]>(async (root) => {
        const at = app.workspaces.get(root).root
        const files = await contracts.list(at)
        const ok = await Promise.all(files.map(({ rel }) => canRead(path.join(at, rel))))
        return files.filter((_, n) => !ok[n]).map(({ rel }) => rel)
      }, follow),
      /** null: the file is gone. */
      doc: snapshot<{ root: string; rel: string }, ContractInfo | null>(async ({ root, rel }) => {
        const known = (await contracts.list(app.workspaces.get(root).root)).some((file) => file.rel === rel)
        if (!known) return null
        const file = path.join(root, rel)
        try {
          const [text, doc] = await contracts.read(file)
          return { text, doc, error: null, line: null }
        } catch (error) {
          const text = await fsp.readFile(file, 'utf8').catch(() => '')
          const line = /\bline (\d+)/.exec(reason(error))?.[1]
          return { text: text.length > 2_000_000 ? '' : text, doc: null, error: why(error).split('\n')[0]!, line: line ? Number(line) : null }
        }
      }, ({ root, rel }, changed) => follow(root, changed, rel))
    }
  }
}
