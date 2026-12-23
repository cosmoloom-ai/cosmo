import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { t, tf } from '../i18n'
import { replaceFile } from '../store'
import { realPath } from './real_path'

const WINDOWS = process.platform === 'win32'

/** What is at `file` itself, a link too; `null` when nothing is. */
const at = (file: string): fs.Stats | null => fs.lstatSync(file, { throwIfNoEntry: false }) ?? null

const badName = (): Error => new Error(t('files.bad_name'))
const exists = (rel: string): Error => new Error(tf('files.exists', { name: rel }))

/** A name typed for a new or renamed entry: one path segment. */
function checkName(typed: string): string {
  const name = typed.trim()
  // On Windows a colon would write into a hidden stream of another file.
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name) || (WINDOWS && name.includes(':'))) throw badName()
  return name
}

/** A name typed for something new. It can bring folders along (`parts/wheel.ts`), which are made with it. */
const checkNewName = (typed: string): string => typed.trim().split('/').map(checkName).join('/')

/** `root/rel`, refusing paths that climb out of the root. */
export function resolve(root: string, rel: string): string {
  if (rel.split(WINDOWS ? /[/\\]/ : '/').includes('..')) throw badName()
  return path.join(root, rel)
}

function joinRel(dir: string, name: string): string {
  const folder = dir.replace(/^\/+|\/+$/g, '')
  return folder ? `${folder}/${name}` : name
}

/** A new empty file `dir/name`; returns its path. */
export function createFile(root: string, dir: string, name: string): string {
  const rel = joinRel(dir, checkNewName(name))
  const file = resolve(root, rel)
  if (at(file)) throw exists(rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '', { flag: 'wx' })
  return rel
}

/** A new folder `dir/name`; returns its path. */
export function createDir(root: string, dir: string, name: string): string {
  const rel = joinRel(dir, checkNewName(name))
  const folder = resolve(root, rel)
  if (at(folder)) throw exists(rel)
  fs.mkdirSync(folder, { recursive: true })
  return rel
}

/** Rename `rel` in its folder; returns the new path. */
export const rename = (root: string, rel: string, name: string): string => moveTo(root, rel, joinRel(parentOf(rel), checkName(name)))

/** Move `rel` into the folder `dir` (`''`: the root); returns the new path. */
export function moveInto(root: string, rel: string, dir: string): string {
  if (`${dir}/`.startsWith(`${rel}/`)) throw new Error(t('files.move_into_self'))
  return moveTo(root, rel, joinRel(dir, rel.slice(rel.lastIndexOf('/') + 1)))
}

const parentOf = (rel: string): string => rel.slice(0, Math.max(rel.lastIndexOf('/'), 0))

function moveTo(root: string, rel: string, to: string): string {
  if (to === rel) return rel
  const [source, target] = [resolve(root, rel), resolve(root, to)]
  const [moved, there] = [at(source), at(target)]
  // Only another case of its own name (on a disk that ignores case) may be there already.
  if (there && !(there.ino === moved?.ino && there.dev === moved.dev && rel.toLowerCase() === to.toLowerCase())) throw exists(to)
  fs.renameSync(source, target)
  return to
}

/** `name.ext`, `name copy.ext`, `name copy 2.ext`; a dotfile keeps its whole name before the ending. */
export function copyName(name: string, copy: number): string {
  if (copy === 0) return name
  const suffix = copy === 1 ? ' copy' : ` copy ${copy}`
  const { name: stem, ext } = path.parse(name)
  return `${stem}${suffix}${ext}`
}

/** A copy of `rel` beside it, under a free name; returns its path. */
export const duplicate = (root: string, rel: string): Promise<string> => copyInto(root, resolve(root, rel), parentOf(rel))

/** Copy a file or folder from outside (dropped from the system's file manager) into `dir`, under a free name; returns its path. */
export const import_ = (root: string, source: string, dir: string): Promise<string> => copyInto(root, source, dir)

async function copyInto(root: string, source: string, dir: string): Promise<string> {
  const name = path.basename(source)
  if (!name) throw badName()
  const folder = resolve(root, dir)
  const [from, into] = [realPath(source), realPath(folder)]
  // Through a link, or in another case, too: a folder copied into itself would copy forever.
  if (into === from || into.startsWith(from + path.sep)) throw new Error(t('files.move_into_self'))
  await fsp.mkdir(folder, { recursive: true })
  let copy = 0
  while (at(path.join(folder, copyName(name, copy)))) copy++
  const free = copyName(name, copy)
  // A clone where the file system can (at once, whatever the size). Links inside stay links.
  const how = { recursive: true, dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false, mode: fs.constants.COPYFILE_FICLONE }
  await fsp.cp(source, path.join(folder, free), how)
  return joinRel(dir, free)
}

/** Write a file the user edits so that it is never half written, and links and permissions stay. */
export const saveFile = (file: string, data: string | Uint8Array): void => void replaceFile(file, data)

/** Delete for good (after the user agreed, when the trash failed). Of a link only the link goes. */
export const deletePermanently = (file: string): Promise<void> => fsp.rm(file, { recursive: true, maxRetries: 3 })
