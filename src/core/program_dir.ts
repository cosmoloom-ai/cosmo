import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The folder of the built programs (`index.js`, `cli.js`, `ptyd.js`). The bundler puts code that several of them use into `chunks/`
 * beside them, so a file cannot take its own folder for theirs.
 */
export function programDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.basename(here) === 'chunks' ? path.dirname(here) : here
}
