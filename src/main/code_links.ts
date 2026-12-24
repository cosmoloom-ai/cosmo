import fs from 'node:fs/promises'
import path from 'node:path'
import { inside } from '../core/util/paths'

const NOT_CODE = ['**/node_modules', '**/.git', '**/.cosmo']

/** The file a path in a design leads to: itself, or the first one in the folder or of the pattern (`src/orders/**`). Null: there is none, or it is not in the project. */
export async function fileAt(root: string, named: string): Promise<string | null> {
  const wanted = named.trim().replace(/:\d+(-\d+)?$/, '').replaceAll('\\', '/').replace(/^\.\//, '')
  if (!wanted || path.isAbsolute(wanted) || wanted.split('/').includes('..')) return null
  // A pattern in braces and a link can lead out of the project, too.
  const isOurs = (file: string): boolean => inside(file, root)
  const stat = await fs.stat(path.join(root, wanted)).catch(() => null)
  if (stat && !isOurs(path.join(root, wanted))) return null
  if (stat?.isFile()) return wanted
  const pattern = stat ? path.posix.join(wanted, '**/*') : wanted
  if (!/[*?[{]/.test(pattern)) return null
  for await (const entry of fs.glob(pattern, { cwd: root, withFileTypes: true, exclude: NOT_CODE })) {
    const file = path.join(entry.parentPath, entry.name)
    if (entry.isFile() && isOurs(file)) return path.relative(root, file).split(path.sep).join('/')
  }
  return null
}
