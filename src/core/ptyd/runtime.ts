import fs from 'node:fs'
import path from 'node:path'
import { VERSION } from '../version'

/** What the background core runs with: Node (or the app as Node) and its program. */
export interface Runtime {
  program: string
  main: string
}

/**
 * Windows does not replace a program that runs: were it the app itself, no update could be installed while agents work. So there the
 * core of an installed app runs from a copy in its own folder.
 */
export async function runtime(dir: string, script: string): Promise<Runtime> {
  const installed = script.split(path.sep).includes('app.asar')
  if (process.platform !== 'win32' || !installed) return { program: process.execPath, main: script }
  return copyRuntime(process.execPath, script, path.join(dir, 'bin'))
}

/** Modules the core loads by themselves; the rest is in its program. */
const MODULES = ['node-pty', '@xterm/headless']

/** Copy what the core needs to `<bin>/<version>`, once for each version of the app; copies of others that nothing uses go. */
export async function copyRuntime(program: string, script: string, bin: string): Promise<Runtime> {
  const { size, mtimeMs } = fs.statSync(program)
  const home = path.join(bin, `${VERSION}-${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}`)
  // `<app>/out/main/ptyd.js`
  const app = path.resolve(path.dirname(script), '../..')
  const copy: Runtime = { program: path.join(home, `cosmo-core${path.extname(program)}`), main: path.join(home, 'app', path.relative(app, script)) }
  if (!fs.existsSync(home)) {
    // One that was cut short does not count.
    const part = `${home}.${process.pid}.part`
    fs.rmSync(part, { recursive: true, force: true })
    await copyFile(program, path.join(part, path.basename(copy.program)))
    const beside = fs.readdirSync(path.dirname(program)).filter((name) => /\.(dll|dat|bin)$/i.test(name))
    for (const name of beside) await copyFile(path.join(path.dirname(program), name), path.join(part, name))
    for (const name of ['package.json', path.dirname(path.relative(app, script)), ...MODULES.map((name) => path.join('node_modules', name))]) {
      await copyTree(path.join(app, name), path.join(part, 'app', name))
    }
    try {
      fs.renameSync(part, home)
    } catch (e) {
      // Another start was faster.
      if (!fs.existsSync(home)) throw e
      fs.rmSync(part, { recursive: true, force: true })
    }
  }
  for (const other of fs.readdirSync(bin)) {
    // One whose core still runs cannot be removed.
    if (path.join(bin, other) !== home) fs.rm(path.join(bin, other), { recursive: true, force: true }, () => {})
  }
  return copy
}

/** Plain reads: `from` may be inside the app's archive. Without what only a debugger reads. */
async function copyTree(from: string, to: string): Promise<void> {
  if (!fs.statSync(from).isDirectory()) return copyFile(from, to)
  for (const name of fs.readdirSync(from).filter((name) => !name.endsWith('.pdb'))) await copyTree(path.join(from, name), path.join(to, name))
}

async function copyFile(from: string, to: string): Promise<void> {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  await fs.promises.copyFile(from, to)
}
