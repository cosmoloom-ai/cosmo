import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import * as home from './home'
import { spawn, which } from './process'
import { envValue } from './process/windows'
import type { Machine } from './remote'
import { reason } from './util/paths'

/** The "Open in" menu of a worktree: the external editors on this computer, each started on its folder by its command. */
const EDITORS = [
  { id: 'vscode', label: 'VS Code', command: 'code' },
  { id: 'vscode-insiders', label: 'VS Code Insiders', command: 'code-insiders' },
  { id: 'cursor', label: 'Cursor', command: 'cursor' },
  { id: 'zed', label: 'Zed', command: 'zed' },
  { id: 'windsurf', label: 'Windsurf', command: 'windsurf' },
  { id: 'devin-desktop', label: 'Devin Desktop', command: 'devin-desktop' },
  { id: 'antigravity-ide', label: 'Antigravity', command: 'antigravity-ide' },
  { id: 'idea', label: 'IntelliJ IDEA', command: 'idea' },
  { id: 'webstorm', label: 'WebStorm', command: 'webstorm' },
  { id: 'pycharm', label: 'PyCharm', command: 'pycharm' },
  { id: 'rustrover', label: 'RustRover', command: 'rustrover' },
  { id: 'goland', label: 'GoLand', command: 'goland' },
  { id: 'clion', label: 'CLion', command: 'clion' },
  { id: 'rider', label: 'Rider', command: 'rider' },
  { id: 'phpstorm', label: 'PhpStorm', command: 'phpstorm' },
  { id: 'fleet', label: 'Fleet', command: 'fleet' },
  { id: 'sublime', label: 'Sublime Text', command: 'subl' }
]

/** An editor found on this computer. */
export interface Editor {
  id: string
  label: string
  exe: string
}

/** The editors on this computer. */
export async function detect(): Promise<Editor[]> {
  const onPath = await programsOnPath()
  return EDITORS.flatMap(({ id, label, command }) => {
    const exe = (onPath.has(command) && which(command)) || bundled(command).find((file) => fs.existsSync(file))
    return exe ? { id, label, exe } : []
  })
}

/** The names in the folders of PATH: one listing each, where a look for every editor would be thousands of files on Windows. */
async function programsOnPath(): Promise<Set<string>> {
  const folders = (envValue(process.env, 'PATH') ?? '').split(path.delimiter).filter(Boolean)
  const listings = await Promise.all(folders.map((folder) => fsp.readdir(folder).catch(() => [])))
  return new Set(listings.flat().map((file) => path.parse(file).name.toLowerCase()))
}

/** Where VS Code's installers put its command when it is not on PATH. */
function bundled(command: string): string[] {
  if (command !== 'code' && command !== 'code-insiders') return []
  const insiders = command === 'code-insiders'
  if (process.platform === 'darwin') {
    const file = `Applications/Visual Studio Code${insiders ? ' - Insiders' : ''}.app/Contents/Resources/app/bin/${command}`
    return [path.join('/', file), path.join(home.dir(), file)]
  }
  if (process.platform !== 'win32') return []
  const local = home.localAppData()
  const bases = [local && path.join(local, 'Programs'), process.env.ProgramFiles]
  return bases.flatMap((base) => (base ? path.join(base, `Microsoft VS Code${insiders ? ' Insiders' : ''}`, 'bin', `${command}.cmd`) : []))
}

/** Open a folder in an editor: on its machine for an SSH workspace, else here (a WSL share is a folder like any other). */
export async function openAt(editor: Editor, folder: string): Promise<void> {
  try {
    const { placeOf } = await import('./remote')
    const place = placeOf(folder)
    if (place?.kind === 'ssh') await launch(editor.exe, remoteArgs(editor.id, place.machine, place.path))
    else await launch(editor.exe, [folder], folder)
  } catch (e) {
    throw new Error(`${editor.label}: ${reason(e)}`, { cause: e })
  }
}

/** Editors that take a file together with the folder it belongs to. */
const TAKES_BOTH = ['vscode', 'vscode-insiders', 'cursor', 'windsurf', 'zed', 'sublime']

/** Open a file of `folder` in an editor; on an SSH machine the folder, for no editor takes a single file there. */
export async function openFileAt(editor: Editor, folder: string, file: string): Promise<void> {
  const { placeOf } = await import('./remote')
  if (placeOf(folder)?.kind === 'ssh') return openAt(editor, folder)
  try {
    await launch(editor.exe, TAKES_BOTH.includes(editor.id) ? [folder, file] : [file], folder)
  } catch (e) {
    throw new Error(`${editor.label}: ${reason(e)}`, { cause: e })
  }
}

/** Start an editor and let it run on its own. */
function launch(exe: string, args: string[], cwd?: string): Promise<void> {
  return new Promise((started, failed) => {
    const child = spawn(exe, args, { cwd, stdio: 'ignore' })
    child.once('error', failed).once('spawn', started).unref()
  })
}

const SSH_EDITORS = ['vscode', 'vscode-insiders', 'cursor', 'zed']

/** Whether an editor opens the folders of SSH machines by itself. */
export const opensSsh = (id: string): boolean => SSH_EDITORS.includes(id)

/**
 * What makes an editor open `folder` on an SSH machine. A target without a user or port is an alias: ssh reads the rest from
 * its config. VS Code and Cursor cannot be given a port, so another one than 22 needs an alias.
 */
export function remoteArgs(id: string, { label, target: typed, port }: Machine, folder: string): string[] {
  if (!opensSsh(id)) throw new Error(`this editor opens only folders on this computer; VS Code, Cursor and Zed open ${label} over SSH`)
  const target = typed.trim()
  if (!target || target.startsWith('-') || /[\0-\x1f\x7f]/.test(target)) throw new Error(`${label} has no usable SSH target`)
  if (id === 'zed') return [zedUrl(target, port, folder)]
  if (port !== null && port !== 22) throw new Error(`${label} uses port ${port}: add an alias for it to your SSH config to open it in this editor`)
  return ['--remote', `ssh-remote+${target}`, folder]
}

function zedUrl(target: string, port: number | null, folder: string): string {
  if (!folder.startsWith('/')) throw new Error(`Zed opens SSH folders by absolute path; ${folder} is not one`)
  const at = target.lastIndexOf('@') + 1
  const [user, host] = [target.slice(0, at), target.slice(at)]
  const isAlias = at === 0 && port === null
  const address = `${user}${host.includes(':') ? `[${host}]` : host}${isAlias ? '' : `:${port ?? 22}`}`
  return `ssh://${address}${folder.split('/').map(encodeURIComponent).join('/')}`
}
