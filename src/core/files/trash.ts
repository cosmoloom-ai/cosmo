import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as home from '../home'
import { t } from '../i18n'
import { run } from '../process'
import { logWarn } from '../store/log'
import { ancestors, reason } from '../util/paths'
import { copyName } from './ops'

const LIMIT_MS = 60_000

/** Move a file or folder to the system's trash. Only when that fails is the user asked about deleting it for good. */
export async function trash(file: string): Promise<void> {
  const target = path.resolve(file)
  if (!fs.lstatSync(target, { throwIfNoEntry: false })) return
  try {
    // A test has a home of its own, and so a trash of its own.
    if (process.env.COSMO_TEST) await trashOnLinux(target, path.join(home.dir(), '.local/share/Trash'))
    else if (process.platform === 'darwin') await onMac(target)
    else if (process.platform === 'win32') await onWindows(target)
    else await trashOnLinux(target)
  } catch (e) {
    logWarn(`trash ${target}: ${reason(e)}`)
    throw new Error(t('files.no_trash'), { cause: e })
  }
}

const FINDER = 'tell application "Finder" to delete POSIX file (item 1 of argv)'

/** `trash` ships with macOS 15; before that Finder does it, which asks for permission once. */
async function onMac(file: string): Promise<void> {
  const cwd = path.dirname(file)
  if (fs.existsSync('/usr/bin/trash')) await run('/usr/bin/trash', ['-s', file], { cwd, limit: LIMIT_MS })
  else await run('osascript', ['-e', 'on run argv', '-e', FINDER, '-e', 'end run', file], { cwd, limit: LIMIT_MS })
}

async function onWindows(file: string): Promise<void> {
  const script = `$ErrorActionPreference = 'Stop'
Import-Module Microsoft.PowerShell.Utility
Add-Type -AssemblyName Microsoft.VisualBasic
$file = $env:COSMO_TRASH
$method = if ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::Directory) { 'DeleteDirectory' } else { 'DeleteFile' }
[Microsoft.VisualBasic.FileIO.FileSystem]::$method($file, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException')`
  await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { cwd: path.dirname(file), env: { COSMO_TRASH: file }, limit: LIMIT_MS })
  if (fs.existsSync(file)) throw new Error('it is still there')
}

/** The trash of freedesktop.org: `own`, the user's, for files on the same disk, else one at the top of the file's disk. */
export async function trashOnLinux(file: string, own = path.join(process.env.XDG_DATA_HOME || path.join(home.dir(), '.local/share'), 'Trash')): Promise<void> {
  const device = fs.lstatSync(file).dev
  const nearest = [...ancestors(own)].find((d) => fs.existsSync(d))!
  if (fs.statSync(nearest).dev === device) return moveToTrash(file, own, file)
  const top = topOf(path.dirname(file), device)
  return moveToTrash(file, trashAt(top), path.relative(top, file))
}

/** The highest folder above `dir` on the same disk. */
function topOf(dir: string, device: number): string {
  let top = dir
  for (const up of ancestors(dir)) {
    if (fs.statSync(up).dev !== device) break
    top = up
  }
  return top
}

/** `.Trash/<uid>` where the administrator made a shared one that is safe to use, else `.Trash-<uid>`. */
function trashAt(top: string): string {
  const uid = String(os.userInfo().uid)
  const shared = fs.lstatSync(path.join(top, '.Trash'), { throwIfNoEntry: false })
  const sticky = 0o1000
  return shared?.isDirectory() && shared.mode & sticky ? path.join(top, '.Trash', uid) : path.join(top, `.Trash-${uid}`)
}

/** `original`: where it was, as the trash notes it. */
async function moveToTrash(file: string, folder: string, original: string): Promise<void> {
  const [files, info] = [path.join(folder, 'files'), path.join(folder, 'info')]
  for (const dir of [files, info]) await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
  const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19)
  const note = `[Trash Info]\nPath=${original.split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${date}\n`
  for (let copy = 0; ; copy++) {
    const name = copyName(path.basename(file), copy)
    const noted = path.join(info, `${name}.trashinfo`)
    try {
      // The note is made first: it is what reserves the name.
      await fsp.writeFile(noted, note, { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw e
    }
    try {
      return await fsp.rename(file, path.join(files, name))
    } catch (e) {
      await fsp.rm(noted, { force: true })
      throw e
    }
  }
}
