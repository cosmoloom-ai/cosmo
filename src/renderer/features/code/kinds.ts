/** What a file is shown as. */
export type FileKind = 'text' | 'markdown' | 'mermaid' | 'picture' | 'svg' | 'table' | 'notebook' | 'pdf'

const KINDS: Record<string, FileKind> = {
  md: 'markdown', markdown: 'markdown', mdx: 'markdown', mmd: 'mermaid', mermaid: 'mermaid', svg: 'svg', csv: 'table', tsv: 'table', ipynb: 'notebook', pdf: 'pdf',
  png: 'picture', jpg: 'picture', jpeg: 'picture', gif: 'picture', webp: 'picture', bmp: 'picture', ico: 'picture', avif: 'picture', tif: 'picture', tiff: 'picture'
}

export const kindOf = (path: string): FileKind => KINDS[/\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? 'text'

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
/** The folder a file is in; empty for the project's own. */
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const joined = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name)
/** Whether a path is `folder` or in it. */
export const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`)
