import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

let root: string | null = null

/** The folder of the files that ship with the app (locales, detection rules, icons, plugins). */
export function resourcesDir(): string {
  if (root) return root
  const packaged = (process as { resourcesPath?: string }).resourcesPath
  const isOurs = (dir: string | undefined): dir is string => !!dir && fs.existsSync(path.join(dir, 'locales'))
  root = [process.env.COSMO_RESOURCES_DIR, packaged && path.join(packaged, 'resources')].find(isOurs) ?? null
  // Without packaging they are in the project, above the built files and above the source.
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); !root; dir = path.dirname(dir)) {
    if (isOurs(path.join(dir, 'resources'))) root = path.join(dir, 'resources')
    else if (dir === path.dirname(dir)) throw new Error('the files that ship with Cosmo are missing: install it again')
  }
  return root
}

/** The path of the shipped file `name` (`detect/claude.toml`). */
export const resource = (name: string): string => path.join(resourcesDir(), name)

const texts = new Map<string, string>()

/** The text of the shipped file `name`, read once. */
export function resourceText(name: string): string {
  let text = texts.get(name)
  if (text === undefined) texts.set(name, (text = fs.readFileSync(resource(name), 'utf8')))
  return text
}
