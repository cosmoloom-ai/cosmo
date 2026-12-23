import fs from 'node:fs'
import path from 'node:path'
import { capture } from '../process'
import { envValue } from '../process/windows'
import { ancestors, inside } from '../util/paths'

const WINDOWS = process.platform === 'win32'

/** An interpreter that can run cells. */
export interface Python {
  program: string
  /** Arguments before all others (`-3` for the launcher of Windows). */
  args: string[]
  /** How the user knows it: `.venv`, `analysis/.conda`, `py -3`. */
  label: string
}

const ENVIRONMENTS = ['.venv', 'venv', '.conda']

/**
 * The interpreters for a notebook, the most likely first: the environments in its folder and in those above it up to the project's,
 * then what is on the PATH.
 */
export function interpreters(notebook: string, root: string): Python[] {
  const found: Python[] = []
  for (const dir of ancestors(path.dirname(notebook))) {
    if (!inside(dir, root)) break
    for (const name of ENVIRONMENTS) {
      const program = inEnvironment(path.join(dir, name))
      if (program) found.push({ program, args: [], label: path.relative(root, path.join(dir, name)).replaceAll('\\', '/') })
    }
  }
  for (const [name, ...args] of WINDOWS ? [['py', '-3'], ['python']] : [['python3'], ['python']]) {
    const program = onPath(name!)
    if (program) found.push({ program, args, label: [name, ...args].join(' ') })
  }
  return found
}

const isFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false

function inEnvironment(dir: string): string | null {
  const places = WINDOWS ? ['Scripts/python.exe', 'python.exe'] : ['bin/python', 'bin/python3']
  return places.map((place) => path.join(dir, place)).find(isFile) ?? null
}

/** A program on the PATH. The `python.exe` in `WindowsApps` is left out: it opens the store. */
function onPath(name: string): string | null {
  const folders = (envValue(process.env, 'PATH') ?? '').split(path.delimiter).filter((dir) => dir && !(WINDOWS && /windowsapps/i.test(dir)))
  return folders.map((dir) => path.join(dir, WINDOWS ? `${name}.exe` : name)).find(isFile) ?? null
}

const INSTALL_LIMIT_MS = 10 * 60_000
/** How much of what pip said is told when it fails. */
const SAID = 4000

/** Installs what running cells needs into an interpreter's environment. Throws with the end of what pip said. */
export async function installKernel({ program, args }: Python, cwd: string, signal?: AbortSignal): Promise<void> {
  const python = (...more: string[]) => capture(program, [...args, ...more], { cwd, limit: INSTALL_LIMIT_MS, signal })
  const install = () => python('-m', 'pip', 'install', '-U', 'ipykernel')
  let result = await install()
  if (!result.success && result.stderr.includes('No module named pip')) {
    await python('-m', 'ensurepip')
    result = await install()
  }
  if (!result.success) throw new Error((result.stderr.trim() || result.stdout.trim()).slice(-SAID))
}
