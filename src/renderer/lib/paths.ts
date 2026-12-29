/** Windows writes `\` between folders; what Cosmo says of a project's files has `/` everywhere. */
const isWindows = (path: string): boolean => /^([a-z]:)?\\|^[a-z]:\//i.test(path)

/** The whole path of the file `rel` in `folder`, written as the system does: to be copied. */
export const fullPath = (folder: string, rel: string): string => (isWindows(folder) ? `${folder}\\${rel}`.replaceAll('/', '\\') : `${folder}/${rel}`)

/** A file as Code names it: from the project's folder on when it is in there, else as it is. */
export function inProject(root: string, file: string): string {
  if (!isWindows(root)) return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
  const plain = file.replaceAll('\\', '/')
  return plain.toLowerCase().startsWith(`${root.replaceAll('\\', '/').toLowerCase()}/`) ? plain.slice(root.length + 1) : file
}

/** Whether a text ends within a path of Windows: a `\` that follows there parts two folders. */
export const endsInWindowsPath = (text: string): boolean => /(?:^|[\s("'])(?:[a-z]:|~|%\w+%|\$env:\w+)(?:\\\S*)?$/i.test(text)
