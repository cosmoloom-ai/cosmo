import type { FolderEntry } from '../../../../shared/files'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { openFile, pathGone, pathMoved, setCode, toggleFolder } from '../code_state'
import { folderOf, nameOf } from '../kinds'

/** What the tree does to files. Each says what happened, with a way back where there is one. */

export async function createEntry(root: string, folder: string, name: string, kind: 'file' | 'folder'): Promise<void> {
  if (folder) toggleFolder(root, folder, true)
  const made = await attempt(() => (kind === 'file' ? api.files.newFile(root, folder, name) : api.files.newFolder(root, folder, name)))
  if (!made) return
  if (kind === 'file') openFile(root, made, { keep: true, focus: true })
  else {
    toggleFolder(root, made, true)
    setCode(root, { picked: made })
  }
}

export async function renameEntry(root: string, path: string, name: string): Promise<void> {
  const to = await attempt(() => api.files.rename(root, path, name))
  if (to && to !== path) pathMoved(root, path, to)
}

export async function moveEntry(root: string, path: string, folder: string): Promise<void> {
  if (folderOf(path) === folder) return
  const to = await attempt(() => api.files.move(root, path, folder))
  if (!to) return
  pathMoved(root, path, to)
  setCode(root, { picked: to })
  toast({
    id: 'code moved', title: t('code.moved', { name: nameOf(path), folder: folder || t('code.project_folder') }), tone: 'ok',
    actions: [{ label: t('code.undo'), run: () => void attempt(async () => pathMoved(root, to, await api.files.move(root, to, folderOf(path)))) }]
  })
}

export async function duplicateEntry(root: string, { path, dir }: { path: string } & Pick<FolderEntry, 'dir'>): Promise<void> {
  const made = await attempt(() => api.files.duplicate(root, path))
  if (!made) return
  setCode(root, { picked: made })
  if (!dir) openFile(root, made)
}

/** Copies files of the system into a folder. */
export async function importFiles(root: string, files: readonly File[], folder: string): Promise<void> {
  const sources = files.map((file) => window.cosmo.pathOf(file)).filter(Boolean)
  if (!sources.length) return
  const made = await attempt(() => api.files.import(root, sources, folder))
  if (!made?.length) return
  if (folder) toggleFolder(root, folder, true)
  setCode(root, { picked: made[0]! })
  toast({ title: made.length === 1 ? t('code.imported_one', { name: nameOf(made[0]!) }) : t('code.imported', { n: made.length }), tone: 'ok' })
}

/** Moves to the trash. False: this system has none for it, and the user has to say whether it goes for good. */
export async function deleteEntry(root: string, path: string): Promise<boolean> {
  let undo: number | null
  try {
    ;({ undo } = await api.files.remove(root, path))
  } catch {
    return false
  }
  pathGone(root, path)
  const back = undo
  toast({
    id: 'code deleted', title: t('code.deleted', { name: nameOf(path) }), tone: 'ok', stay: 8000,
    ...(back !== null && { actions: [{ label: t('code.undo'), run: () => void attempt(async () => {
      await api.files.undo(back)
      setCode(root, { picked: path })
    }) }] })
  })
  return true
}

/** Whether something of this name is in the folder already, however it is written: many disks do not tell `A` from `a`. */
export const isTaken = (entries: readonly FolderEntry[] | null, name: string, except?: string): boolean =>
  Boolean(entries?.some((entry) => entry.name !== except && entry.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase()))

