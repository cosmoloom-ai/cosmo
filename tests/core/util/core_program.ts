import fs from 'node:fs'
import path from 'node:path'
import { rolldown } from 'rolldown'
import { root } from './sandbox'

const project = path.resolve(import.meta.dirname, '../../..')

/** The background core's program, built as the app's is. Returns its path. */
export const coreProgram = (): Promise<string> => built(path.join(project, 'src/core/ptyd/main.ts'), 'ptyd')

/** A program of its own out of `input`, a file of the project or one that uses its files. Returns its path. */
export async function built(input: string, name: string): Promise<string> {
  const app = path.join(root, 'app')
  if (!fs.existsSync(app)) {
    fs.mkdirSync(app)
    fs.symlinkSync(path.join(project, 'node_modules'), path.join(app, 'node_modules'))
  }
  const bundle = await rolldown({ input, platform: 'node', external: [/^node:/, 'node-pty', '@xterm/headless'] })
  await bundle.write({ dir: path.join(app, 'out/main'), format: 'es', entryFileNames: `${name}.mjs` })
  await bundle.close()
  return path.join(app, `out/main/${name}.mjs`)
}
