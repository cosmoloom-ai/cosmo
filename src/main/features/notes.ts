import path from 'node:path'
import * as memory from '../../core/memory'
import { freeId } from '../../core/manifest'
import { SaveError } from '../../core/memory'
import type { NoteInfo, NotesOf } from '../../shared/notes'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

const README = 'README'

/** The memory the agents share, and the user's own notes: Markdown files. Writing, renaming and deleting them goes through the files. */
export const notesFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const dirOf = (root: string, of: NotesOf): string => (of === 'memory' ? storeOf(root).memoryDir() : storeOf(root).notesDir())
  const relative = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/')

  return {
    call: {
      /** A new note under a name nobody has; its name. */
      create(root: string, of: NotesOf, title: string, body = ''): string {
        const dir = dirOf(root, of)
        const taken = memory.listIn(dir).map(({ name }) => name.toLowerCase())
        const wanted = memory.noteName(title)
        const name = memory.saveIn(dir, freeId(taken.includes(wanted.toLowerCase()) ? `${wanted}-2` : wanted, taken), body || `# ${title.trim()}\n\n`, null)
        app.workspaces.get(root).ws.events.bump(of === 'memory' ? 'memory' : 'design', [relative(root, dir)])
        return name
      },
      /** The new name, as it is in a file's name; refused where another note has it. */
      nameFor(root: string, of: NotesOf, name: string, title: string): string {
        const wanted = memory.noteName(title)
        const other = memory.listIn(dirOf(root, of)).find((note) => note.name !== name && note.name.toLowerCase() === wanted.toLowerCase())
        if (other) throw new SaveError('exists', other.name)
        return wanted
      }
    },
    live: {
      list: snapshot<{ root: string; of: NotesOf }, NoteInfo[]>(({ root, of }) => {
        const dir = dirOf(root, of)
        return memory.listIn(dir).filter(({ name }) => of === 'memory' || name !== README)
          .map(({ name, body, modified }) => ({ name, path: relative(root, path.join(dir, `${name}.md`)), summary: memory.summary(body), modified }))
      }, ({ root, of }, changed) => app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => {
        if (of === 'memory' ? domain === 'memory' : domain === 'design' && (!ids.length || ids.some((id) => id === '.cosmo' || id.startsWith('.cosmo/notes')))) changed()
      }))
    }
  }
}
