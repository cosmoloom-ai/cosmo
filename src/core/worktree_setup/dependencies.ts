import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { repository } from '../git'
import { LOCAL_LIMIT } from '../git_ops'
import { capture } from '../process'
import { mapLimit } from '../util/async'
import { reason } from '../util/paths'

/**
 * Installed packages in a new worktree. Git leaves them out, so without them the first check of an agent fails for a reason that has
 * nothing to do with its work, and it spends a turn on finding out why. They are copies, not links: an agent that installs something must not
 * change the user's own checkout. Where the disk can share blocks (macOS, Btrfs, XFS) a copy takes seconds and no room.
 */

/** Folders package managers fill. A Python environment may have any name; its `pyvenv.cfg` tells. */
const NAMES = new Set(['node_modules', 'vendor', 'Pods'])
/** A copy that takes longer than this is given up: then the agent installs what it needs. */
const COPY_MS = 90_000

/** Paths of the folders with installed packages in the checkout `top` that git ignores. */
export async function dependencyFolders(top: string): Promise<string[]> {
  const { code, stdout } = await capture('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: top, limit: LOCAL_LIMIT })
  if (code !== 0) return []
  const folders = stdout.split('\0').filter((entry) => entry.endsWith('/')).map((entry) => entry.slice(0, -1))
  return folders.filter((rel) => NAMES.has(path.posix.basename(rel)) || isPythonEnv(path.join(top, rel)))
}

const isPythonEnv = (folder: string): boolean => fs.existsSync(path.join(folder, 'pyvenv.cfg'))

/** Copies them into `worktree`; what is there already stays. `line` gets what was done. */
export async function bringDependencies(root: string, worktree: string, line: (text: string) => void = () => {}): Promise<void> {
  // In a repository with several projects they may lie above the one Cosmo has open.
  const [from, to] = [repository(root)?.top, repository(worktree)?.top]
  if (!from || !to || from === to) return
  await mapLimit(await dependencyFolders(from), 2, async (rel) => {
    const target = path.join(to, rel)
    // Its package is not in the branch of this worktree.
    if (fs.lstatSync(target, { throwIfNoEntry: false }) || !fs.existsSync(path.dirname(target))) return
    try {
      await copyTree(path.join(from, rel), target)
      if (isPythonEnv(target)) await moveEnv(target, from, to)
      line(`⧉ copied ${rel}`)
    } catch (e) {
      await fsp.rm(target, { recursive: true, force: true })
      line(`⚠ ${rel} not copied: ${reason(e)}`)
    }
  })
}

async function copyTree(from: string, to: string): Promise<void> {
  // The systems' own programs are more than twice as fast as Node here.
  const flags = process.platform === 'darwin' ? ['-cRp'] : ['-Rp', '--reflink=auto']
  if (process.platform === 'win32') return fsp.cp(from, to, { recursive: true, verbatimSymlinks: true })
  const { code, stderr } = await capture('/bin/cp', [...flags, from, to], { cwd: path.dirname(from), limit: COPY_MS })
  if (code !== 0) throw new Error(stderr.trim().split('\n', 1)[0] || `cp: exit ${code}`)
}

/**
 * A Python environment knows where it lies: its programs begin with the path of its interpreter, and a package installed with `pip install -e .`
 * is a path to the source. Left like that, the tests in a worktree would run the code of the user's checkout, and pass.
 */
async function moveEnv(env: string, from: string, to: string): Promise<void> {
  const files = [path.join(env, 'pyvenv.cfg'), ...(await inFolder(path.join(env, process.platform === 'win32' ? 'Scripts' : 'bin')))]
  for (const site of await sitePackages(env)) {
    for (const file of await inFolder(site)) {
      if (/\.(pth|egg-link)$|^__editable__.*\.py$/.test(path.basename(file))) files.push(file)
      else if (file.endsWith('.dist-info')) files.push(path.join(file, 'direct_url.json'))
    }
  }
  // Byte by byte, so that whatever else such a file holds stays as it is.
  const [was, is] = [from, to].map((folder) => Buffer.from(folder).toString('latin1')) as [string, string]
  const old = new RegExp(`${was.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'g')
  await mapLimit(files, 16, async (file) => {
    const stat = await fsp.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > 1024 * 1024) return
    const text = await fsp.readFile(file, 'latin1')
    const moved = text.replace(old, () => is)
    if (moved !== text && !text.includes('\0')) await fsp.writeFile(file, moved, 'latin1')
  })
}

const inFolder = async (folder: string): Promise<string[]> => (await fsp.readdir(folder).catch(() => [])).map((name) => path.join(folder, name))

async function sitePackages(env: string): Promise<string[]> {
  if (process.platform === 'win32') return [path.join(env, 'Lib', 'site-packages')]
  return (await inFolder(path.join(env, 'lib'))).map((python) => path.join(python, 'site-packages'))
}
