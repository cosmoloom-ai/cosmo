import { askAndPrint } from './app'
import { Usage } from './command'
import type { Context, Words } from './context'
import { annotation, type Annotation } from './panes'
import { folderOf } from './paths'

// Workspaces and tabs, as scripts drive them.

interface Create {
  cwd: string | null
  name: string | null
  focus: boolean
}

export const list = (c: Context): Promise<void> => askAndPrint(c, 'workspace.list', {})

export const create = (c: Context, a: Create): Promise<void> =>
  askAndPrint(c, 'workspace.create', { cwd: folderOf(a.cwd ?? '.'), name: a.name, focus: a.focus })

/** `get`, `focus` or `close` one. */
export const act = (c: Context, { words: [workspace] }: Words, method: string): Promise<void> => askAndPrint(c, `workspace.${method}`, { workspace })

export const rename = (c: Context, a: Rename): Promise<void> => askAndPrint(c, 'workspace.rename', { workspace: a.words[0], name: nameOf(a) })

interface Rename extends Words {
  clear: boolean
}

/** Empty (`--clear`) gives the default name back. */
function nameOf({ words: [, ...words], clear }: Rename): string {
  if (words.length === 0 && !clear) throw new Usage()
  return clear ? '' : words.join(' ')
}

export const annotate = (c: Context, a: Words & Annotation): Promise<void> =>
  askAndPrint(c, 'workspace.annotate', { workspace: a.words[0], ...annotation(a) })

export const listTabs = (c: Context, a: { workspace: string | null }): Promise<void> => askAndPrint(c, 'tab.list', { workspace: a.workspace })

export const createTab = (c: Context, a: Create & { workspace: string | null }): Promise<void> =>
  askAndPrint(c, 'tab.create', { workspace: a.workspace, cwd: a.cwd === null ? null : folderOf(a.cwd), name: a.name, focus: a.focus })

export const actOnTab = (c: Context, { words: [tab] }: Words, method: string): Promise<void> => askAndPrint(c, `tab.${method}`, { tab })

export const renameTab = (c: Context, a: Rename): Promise<void> => askAndPrint(c, 'tab.rename', { tab: a.words[0], name: nameOf(a) })
