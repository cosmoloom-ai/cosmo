import fs from 'node:fs'
import path from 'node:path'
import { rolldown } from 'rolldown'
import { root } from './sandbox'

const project = path.resolve(import.meta.dirname, '../../..')

/** The background core's program, built as the app's is. Returns its path. */
export async function coreProgram(): Promise<string> {
  const app = path.join(root, 'app')
  fs.mkdirSync(app)
  fs.symlinkSync(path.join(project, 'node_modules'), path.join(app, 'node_modules'))
  const bundle = await rolldown({ input: path.join(project, 'src/core/ptyd/main.ts'), platform: 'node', external: [/^node:/, 'node-pty', '@xterm/headless'] })
  await bundle.write({ dir: path.join(app, 'out/main'), format: 'es', entryFileNames: 'ptyd.mjs' })
  await bundle.close()
  return path.join(app, 'out/main/ptyd.mjs')
}
