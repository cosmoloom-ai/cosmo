import fs from 'node:fs'
import path from 'node:path'
import { covers } from '../config/workspace_trust'
import { repository } from '../git'
import { Store, toJson, writeAtomic } from '../store'
import { bool, fields, list as listField, num, optStr, str, strs } from '../util/fields'
import { removeWhere } from '../util/lists'
import { ancestors, samePath } from '../util/paths'

/** The task folder's record, at its root. */
export const MANIFEST = '.cosmo-task-folder.json'

/** A repository of the project, as a task folder checked it out. */
export interface MemberCheckout {
  /** Its path in the project. */
  member_id: string
  display_name: string
  /** `folder`: no repository. */
  kind: 'git' | 'folder'
  source_path: string
  checkout_path: string
  /** Its path in the task folder, with `/`. */
  relative_path: string
  branch: string | null
  /** The branch was made for this task folder, so it may be deleted with it. */
  branch_created: boolean
}

export interface TaskFolder {
  id: string
  /** The folder with the repositories. */
  project_root: string
  task_root: string
  branch_name: string
  members: MemberCheckout[]
  /** The project's other top-level entries, linked into the task folder. */
  linked_root_entries: string[]
  created_at: number
  /**
   * Members that are in the task folder but are no worktree Cosmo can check (the `.git` gone or changed). They are not in `members`,
   * and hold files a delete would lose.
   */
  unverified: string[]
}

export const TaskFolder = {
  gitMembers: (tf: TaskFolder): MemberCheckout[] => tf.members.filter((m) => m.kind === 'git')
}

const memberFrom = (raw: unknown): MemberCheckout => {
  const f = fields(raw)
  return {
    member_id: str(f.memberId),
    display_name: str(f.displayName),
    kind: f.kind === 'folder' ? 'folder' : 'git',
    source_path: str(f.sourcePath),
    checkout_path: '',
    relative_path: str(f.relativePath),
    branch: optStr(f.branch),
    branch_created: bool(f.branchCreated, false)
  }
}

/** Write the record of a new task folder. */
export function writeManifest(tf: TaskFolder): void {
  const members = tf.members.map((m) => ({
    memberId: m.member_id,
    displayName: m.display_name,
    kind: m.kind,
    sourcePath: m.source_path,
    checkoutPath: m.checkout_path,
    relativePath: m.relative_path,
    branch: m.branch ?? undefined,
    branchCreated: m.branch_created
  }))
  const record = {
    id: tf.id,
    projectRoot: tf.project_root,
    taskRoot: tf.task_root,
    branchName: tf.branch_name,
    members,
    linkedRootEntries: tf.linked_root_entries,
    createdAt: tf.created_at
  }
  writeAtomic(path.join(tf.task_root, MANIFEST), `${toJson(record)}\n`)
}

/**
 * Read a task folder; null when `taskRoot` is none. A manifest can come with a copied or cloned folder, so its paths are never
 * trusted: each checkout is looked for in the task folder itself, and must be a worktree of a repository in the project folder.
 */
export function read(taskRoot: string): TaskFolder | null {
  const file = path.join(taskRoot, MANIFEST)
  try {
    // Never through a link.
    if (!fs.lstatSync(file).isFile() || !fs.lstatSync(taskRoot).isDirectory()) return null
    const f = fields(JSON.parse(fs.readFileSync(file, 'utf8')))
    const named = listField(f.members, memberFrom)
    const project = str(f.projectRoot)
    const places = { task: taskRoot, realTask: fs.realpathSync.native(taskRoot), realProject: fs.realpathSync.native(project) }
    const members = named.map((m) => verified(m, places))
    const missing = named.filter((m, i) => !members[i] && m.kind === 'git' && isFolderIn(taskRoot, m.relative_path))
    return {
      id: str(f.id),
      project_root: project,
      task_root: taskRoot,
      branch_name: str(f.branchName),
      members: members.filter((m) => m !== null),
      linked_root_entries: strs(f.linkedRootEntries).filter((name) => safeRel(name) === name),
      created_at: num(f.createdAt, 0),
      unverified: missing.map((m) => m.relative_path)
    }
  } catch {
    return null
  }
}

/** A `/` path in the system's form, made only of plain names: no `..`, root or drive. */
export function safeRel(rel: string): string | null {
  const parts = rel.split(/[/\\]/)
  return parts.every((part) => part !== '' && part !== '.' && part !== '..' && !part.includes(':')) ? path.join(...parts) : null
}

function isFolderIn(taskRoot: string, relative: string): boolean {
  const rel = safeRel(relative)
  return rel !== null && (fs.lstatSync(path.join(taskRoot, rel), { throwIfNoEntry: false })?.isDirectory() ?? false)
}

const isIn = (file: string, dir: string): boolean => {
  const rel = path.relative(dir, file)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** The member with its real places; null when it is not what the manifest says. */
function verified(m: MemberCheckout, { task, realTask, realProject }: { task: string; realTask: string; realProject: string }): MemberCheckout | null {
  const rel = safeRel(m.relative_path)
  if (rel === null) return null
  try {
    const checkout = path.join(task, rel)
    const source = fs.realpathSync.native(m.source_path)
    if (!fs.statSync(source).isDirectory() || !isIn(source, realProject)) return null
    if (m.kind === 'git' && !(isIn(fs.realpathSync.native(checkout), realTask) && isWorktreeOf(checkout, source))) return null
    return { ...m, source_path: source, checkout_path: checkout }
  } catch {
    return null
  }
}

/** Whether `checkout` is a linked worktree of the repository at `source`, and that repository knows it as one. */
function isWorktreeOf(checkout: string, source: string): boolean {
  const [at, from] = [repository(checkout), repository(source)]
  if (!at || !from || !samePath(at.top, checkout) || at.git_dir === at.common_dir) return false
  const real = fs.realpathSync.native
  const back = path.resolve(at.git_dir, fs.readFileSync(path.join(at.git_dir, 'gitdir'), 'utf8').trim())
  return real(at.common_dir) === real(from.common_dir) && real(back) === real(path.join(checkout, '.git'))
}

/** May git run by itself in this task folder? Only in a project the user trusted. */
export const trusted = (tf: TaskFolder): boolean => covers(tf.project_root)

/** Is `folder` a task folder's root? */
export const isTaskFolder = (folder: string): boolean => read(folder) !== null

/** The task folder `dir` is in. */
export function containing(dir: string): TaskFolder | null {
  for (const folder of ancestors(dir)) {
    const tf = read(folder)
    if (tf) return tf
  }
  return null
}

/** The project's record of its task folders. */
const INDEX = 'task_folders.json'

/** Put a task folder on its project's list: only listed ones share the project's trust. */
export function enlist(project: string, taskRoot: string): void {
  const store = new Store(project)
  store.ensure()
  store.updateJson(INDEX, strs, (roots) => {
    if (!roots.some((root) => samePath(root, taskRoot))) roots.push(taskRoot)
  })
}

export function delist(project: string, taskRoot: string): void {
  new Store(project).updateJson(INDEX, strs, (roots) => removeWhere(roots, (root) => samePath(root, taskRoot)))
}

/** The project's task folders, oldest first. */
export function list(project: string): TaskFolder[] {
  const roots = new Store(project).readJson(INDEX, strs)
  const found = roots.map(read).filter((tf) => tf !== null && samePath(tf.project_root, project)) as TaskFolder[]
  return found.sort((a, b) => a.created_at - b.created_at || (a.task_root < b.task_root ? -1 : 1))
}
