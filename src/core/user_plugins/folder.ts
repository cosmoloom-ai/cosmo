import fs from 'node:fs/promises'
import path from 'node:path'
import { isBuiltInId } from '../plugin_catalog'
import { checkManifest, MANIFEST_JSON, MANIFEST_TOML, manifestFile, type PluginManifest, readManifest } from '../plugins/manifest'
import { logWarn } from '../store'
import { reason } from '../util/paths'

/** The manifest in `root`, checked; it may not take the id of one of Cosmo's own plugins. */
export function readChecked(root: string): { manifest: PluginManifest; warnings: string[] } {
  const file = manifestFile(root)
  if (!file) throw new Error(`no ${MANIFEST_TOML} or ${MANIFEST_JSON} in ${root}`)
  const manifest = readManifest(file)
  const warnings = checkManifest(manifest)
  if (isBuiltInId(manifest.id)) throw new Error(`plugin id ${manifest.id} is taken by a plugin built into Cosmo`)
  return { manifest, warnings }
}

export async function children(dir: string): Promise<string[]> {
  const names = await fs.readdir(dir).catch(() => [])
  return names.map((name) => path.join(dir, name))
}

const DAY_MS = 24 * 3600_000

/** Whether `file` is there and changed within a day. */
export const isYoung = (file: string): Promise<boolean> =>
  fs.stat(file).then(
    (stat) => Date.now() - stat.mtimeMs < DAY_MS,
    () => false,
  )

/** Delete a folder of Cosmo's own; one the system holds on to stays, and is logged. */
export async function removeDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true }).catch((e: unknown) => logWarn(`could not remove ${dir}: ${reason(e)}`))
}
