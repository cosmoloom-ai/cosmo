import { call } from './app'
import type { Context, Words } from './context'
import { folderOf, pathOf } from './paths'

// Cosmo's repositories are the workspaces open in it.

interface Workspace {
  handle: string
  name: string
  root: string
  active: boolean
}

export async function list(c: Context): Promise<void> {
  const answer: { workspaces: Workspace[] } = await call(c, 'workspace.list', {})
  c.answer(answer, () => {
    for (const w of answer.workspaces) c.say(`${w.active ? '* ' : '  '}${w.handle}  ${w.name}  ${w.root}`)
  })
}

export async function add(c: Context, { words: [word] }: Words): Promise<void> {
  const workspace: Workspace = await call(c, 'workspace.open', { path: folderOf(word!) })
  c.answer(workspace, () => c.say(workspace.root))
}

export async function show(c: Context, { words: [folder] }: Words): Promise<void> {
  c.printFields(await call(c, 'workspace.show', { root: folder === undefined ? null : folderOf(folder) }))
}

export async function openFile(c: Context, a: Words & { line: number | null; focus: boolean }): Promise<void> {
  await call(c, 'file.open', { path: pathOf(a.words[0]!), line: a.line, focus: a.focus })
  c.done()
}

export async function diffFile(c: Context, { words: [file] }: Words): Promise<void> {
  await call(c, 'file.diff', { path: pathOf(file!) })
  c.done()
}
